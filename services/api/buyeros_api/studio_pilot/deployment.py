"""Opt-in deployment portability helpers. Defaults keep the local Windows pilot unchanged."""
from __future__ import annotations

import base64
import ipaddress
import os
import re

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from psycopg.conninfo import conninfo_to_dict
import psycopg


PERMISSIONS = {"user", "password", "host", "port", "dbname", "sslmode"}
ADMIN_USERS = {"postgres", "admin", "administrator", "root", "owner", "superuser"}
ENVELOPE_MAGIC = b"BuyerOS Studio portable backup v2\n"
ENVELOPE_PREFIX = b"v2."


def database_mode(env=None) -> str:
    mode = (env if env is not None else os.environ).get("STUDIO_PILOT_DB_MODE", "local").strip().lower()
    if mode not in {"local", "managed"}:
        raise ValueError("Unsupported Studio database mode")
    return mode


def managed_database_params(dsn: str) -> dict:
    """Validate a managed PostgreSQL DSN and return connection parameters.

    This never attempts a connection. It rejects admin-like users, unencrypted
    transport, local/private hosts and database names that do not clearly
    identify a staging/pilot database.
    """
    if not isinstance(dsn, str) or not dsn or any(char in dsn for char in ("\x00", "\r", "\n")):
        raise ValueError("Invalid managed Studio database configuration")
    try:
        params = conninfo_to_dict(dsn)
    except (psycopg.Error, UnicodeError):
        raise ValueError("Invalid managed Studio database configuration") from None
    if not params or params.keys() - PERMISSIONS:
        raise ValueError("Managed Studio database has unsupported parameters")
    user = str(params.get("user") or "")
    host = str(params.get("host") or "").lower()
    database = str(params.get("dbname") or "")
    sslmode = str(params.get("sslmode") or "")
    port = str(params.get("port") or "5432")
    if not user or user.lower() in ADMIN_USERS or not re.fullmatch(r"[a-z][a-z0-9_]{2,62}", user):
        raise ValueError("Managed Studio requires a dedicated non-admin database user")
    if (not host or host in {"127.0.0.1", "localhost", "::1"} or host.endswith((".local", ".internal"))
            or not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", host) or "." not in host):
        raise ValueError("Managed Studio requires an external database hostname")
    if sslmode not in {"require", "verify-ca", "verify-full"}:
        raise ValueError("Managed Studio requires an encrypted PostgreSQL connection")
    if not re.fullmatch(r"buyeros_(?:staging|pilot|test)[a-z0-9_]*", database):
        raise ValueError("Managed Studio database name must identify staging, pilot or test")
    if not re.fullmatch(r"[0-9]{1,5}", port) or not 1 <= int(port) <= 65535:
        raise ValueError("Invalid managed Studio database port")
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        address = None
    if address is not None and (address.is_private or address.is_loopback or address.is_link_local):
        raise ValueError("Managed Studio requires an external database hostname")
    return {**params, "port": port}


def describe_database(params: dict) -> dict:
    """Return non-secret connection summary for health/readiness or diagnostics."""
    return {"host": params.get("host"), "port": params.get("port"), "dbname": params.get("dbname"),
            "user": params.get("user"), "sslmode": params.get("sslmode")}


def portable_key(env=None) -> bytes | None:
    source = env if env is not None else os.environ
    raw = source.get("STUDIO_PILOT_BACKUP_KEY", "").strip()
    if not raw:
        return None
    try:
        key = base64.urlsafe_b64decode(raw + "=" * (-len(raw) % 4))
    except (ValueError, TypeError):
        raise ValueError("Invalid portable backup key encoding") from None
    if len(key) != 32:
        raise ValueError("Portable backup key must decode to 32 bytes")
    return key


def seal_portable(payload: bytes, key: bytes) -> bytes:
    if len(key) != 32 or not isinstance(payload, bytes):
        raise ValueError("Invalid portable encryption input")
    nonce = os.urandom(12)
    return ENVELOPE_PREFIX + nonce + AESGCM(key).encrypt(nonce, ENVELOPE_MAGIC + payload, ENVELOPE_PREFIX)


def open_portable(envelope: bytes, key: bytes) -> bytes:
    if not isinstance(envelope, bytes) or not envelope.startswith(ENVELOPE_PREFIX) or len(key) != 32:
        raise ValueError("Invalid portable backup envelope")
    body = envelope[len(ENVELOPE_PREFIX):]
    if len(body) <= 12:
        raise ValueError("Invalid portable backup envelope")
    nonce, ciphertext = body[:12], body[12:]
    try:
        plain = AESGCM(key).decrypt(nonce, ciphertext, ENVELOPE_PREFIX)
    except Exception:
        raise ValueError("Portable backup authenticity check failed") from None
    if not plain.startswith(ENVELOPE_MAGIC):
        raise ValueError("Invalid portable backup header")
    return plain[len(ENVELOPE_MAGIC):]
