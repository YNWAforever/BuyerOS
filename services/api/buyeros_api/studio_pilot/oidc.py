"""Hosted OIDC authorization-code sign-in with PKCE for the isolated Studio pilot."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import secrets
import time
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode, urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import RedirectResponse
import httpx
import jwt

from ..api.jwks import JwksError, JwksKeyCache
from ..api.verifier import fetch_jwks_document
from .identity import _hash_passphrase, _sign_in
from .store import Store


OIDC_COOKIE = "studio_pilot_oidc"
OIDC_COOKIE_PATH = "/api/pilot/auth"
OIDC_SCOPE = "openid email profile"


def _challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    return base64.urlsafe_b64encode(digest).decode("ascii").rstrip("=")


@dataclass(frozen=True)
class OidcConfig:
    provider: str
    issuer: str
    authorization_endpoint: str
    token_endpoint: str
    jwks_uri: str
    client_id: str
    client_secret: str
    audience: str
    pinned_jwks: str
    allow_loopback: bool = False

    def describe(self) -> dict:
        return {"provider": self.provider, "issuer": self.issuer}


def _check_endpoint(value: str, *, allow_loopback: bool, field: str) -> str:
    clean = (value or "").strip()
    parsed = urlsplit(clean)
    if parsed.scheme == "https" and parsed.netloc and parsed.username is None:
        return clean
    if allow_loopback and parsed.scheme == "http" and parsed.hostname in {"127.0.0.1", "localhost"}:
        return clean
    raise ValueError(f"OIDC {field} must use HTTPS")


def config_from_env() -> OidcConfig | None:
    if os.environ.get("STUDIO_PILOT_HOSTED") != "1":
        return None
    allow_loopback = os.environ.get("STUDIO_PILOT_OIDC_ALLOW_LOOPBACK") == "1"
    provider = (os.environ.get("STUDIO_PILOT_OIDC_PROVIDER") or "Single sign-on").strip()
    if not 1 <= len(provider) <= 60 or any(ord(char) < 32 for char in provider):
        raise ValueError("Invalid OIDC provider label")
    issuer = _check_endpoint(os.environ.get("STUDIO_PILOT_OIDC_ISSUER", ""), allow_loopback=allow_loopback,
                             field="issuer")
    authorization = _check_endpoint(os.environ.get("STUDIO_PILOT_OIDC_AUTHORIZATION_ENDPOINT", ""),
                                    allow_loopback=allow_loopback, field="authorization endpoint")
    token = _check_endpoint(os.environ.get("STUDIO_PILOT_OIDC_TOKEN_ENDPOINT", ""),
                            allow_loopback=allow_loopback, field="token endpoint")
    pinned = os.environ.get("STUDIO_PILOT_OIDC_JWKS", "").strip()
    raw_jwks_uri = os.environ.get("STUDIO_PILOT_OIDC_JWKS_URI", "").strip()
    if raw_jwks_uri:
        jwks_uri = _check_endpoint(raw_jwks_uri, allow_loopback=allow_loopback, field="JWKS URI")
    elif pinned:
        jwks_uri = "https://pinned.invalid/jwks"
    else:
        raise ValueError("OIDC JWKS URI or pinned JWKS is required")
    if not raw_jwks_uri and not pinned:
        raise ValueError("OIDC JWKS URI or pinned JWKS is required")
    client_id = os.environ.get("STUDIO_PILOT_OIDC_CLIENT_ID", "").strip()
    if not 1 <= len(client_id) <= 200:
        raise ValueError("OIDC client id is required")
    return OidcConfig(
        provider=provider, issuer=issuer, authorization_endpoint=authorization, token_endpoint=token,
        jwks_uri=jwks_uri, client_id=client_id,
        client_secret=os.environ.get("STUDIO_PILOT_OIDC_CLIENT_SECRET", "").strip(),
        audience=os.environ.get("STUDIO_PILOT_OIDC_AUDIENCE", client_id).strip(),
        pinned_jwks=pinned, allow_loopback=allow_loopback,
    )


@dataclass(frozen=True)
class OidcIdentity:
    issuer: str
    subject: str
    email: str


class OidcProvider:
    def __init__(self, config: OidcConfig):
        self.config = config
        if config.pinned_jwks:
            try:
                document = json.loads(config.pinned_jwks)
            except ValueError:
                raise ValueError("Invalid pinned OIDC keys") from None
            if isinstance(document, list):
                document = {"keys": document}
            if not isinstance(document, dict) or not isinstance(document.get("keys"), list) or not document["keys"]:
                raise ValueError("Pinned OIDC keys must contain a keys list")
            snapshot = document

            async def local_keys():
                return snapshot

            self._keys = JwksKeyCache(local_keys)
        else:
            self._keys = JwksKeyCache(lambda: fetch_jwks_document(config.jwks_uri))

    @property
    def name(self) -> str:
        return self.config.provider

    def redirect_uri(self, public_base: str) -> str:
        return public_base.rstrip("/") + "/api/pilot/auth/callback"

    def authorization_url(self, *, redirect_uri: str, state: str, nonce: str, verifier: str) -> str:
        query = urlencode({
            "response_type": "code", "client_id": self.config.client_id, "redirect_uri": redirect_uri,
            "scope": OIDC_SCOPE, "state": state, "nonce": nonce,
            "code_challenge": _challenge(verifier), "code_challenge_method": "S256",
        })
        return self.config.authorization_endpoint + ("&" if "?" in self.config.authorization_endpoint else "?") + query

    async def exchange_code(self, code: str, verifier: str, redirect_uri: str, *, nonce: str,
                            transport=None) -> OidcIdentity:
        data = {
            "grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri,
            "client_id": self.config.client_id, "code_verifier": verifier,
        }
        if self.config.client_secret:
            data["client_secret"] = self.config.client_secret
        try:
            async with httpx.AsyncClient(timeout=10.0, transport=transport) as client:
                response = await client.post(self.config.token_endpoint, data=data,
                                             headers={"Accept": "application/json"})
                response.raise_for_status()
                payload = response.json()
        except (httpx.HTTPError, ValueError, TypeError):
            raise HTTPException(403, "unverified_identity") from None
        if not isinstance(payload, dict) or not isinstance(payload.get("id_token"), str):
            raise HTTPException(403, "unverified_identity")
        return await self.verify_id_token(payload["id_token"], nonce)

    async def verify_id_token(self, id_token: str, nonce: str) -> OidcIdentity:
        try:
            header = jwt.get_unverified_header(id_token)
            if (header.get("alg") != "RS256" or any(name in header for name in ("jku", "x5u", "jwk", "crit", "b64"))
                    or not isinstance(header.get("kid"), str) or not header["kid"]):
                raise ValueError("Unsupported token header")
            key = await self._keys.get_key(header["kid"])
            claims = jwt.decode(
                id_token, key, algorithms=["RS256"], issuer=self.config.issuer,
                audience=self.config.audience, options={"require": ["exp", "iat", "iss", "aud", "sub"]},
            )
            issued = claims.get("iat")
            now = time.time()
            if type(issued) not in (int, float) or issued > now + 60 or now - issued > 600:
                raise ValueError("Stale token")
            if not isinstance(nonce, str) or not isinstance(claims.get("nonce"), str) or not secrets.compare_digest(
                    claims["nonce"], nonce):
                raise ValueError("Wrong nonce")
            if isinstance(claims.get("aud"), list) and claims.get("azp") != self.config.client_id:
                raise ValueError("Wrong authorized party")
            email = claims.get("email")
            if (not isinstance(email, str) or not re.fullmatch(r"[^@\s]{1,128}@[^@\s]{1,190}", email)
                    or claims.get("email_verified") is not True):
                raise ValueError("Unverified email")
            subject = claims.get("sub")
            if (not isinstance(subject, str) or not 0 < len(subject) <= 255 or subject != subject.strip()
                    or any(ord(char) < 32 or ord(char) == 127 for char in subject)):
                raise ValueError("Invalid subject")
            return OidcIdentity(issuer=self.config.issuer, subject=subject, email=email.lower())
        except (JwksError, jwt.PyJWTError, ValueError, TypeError, KeyError, AttributeError):
            raise HTTPException(403, "unverified_identity") from None


def resolve_actor(conn, identity: OidcIdentity) -> str:
    conn.execute("SELECT pg_advisory_xact_lock(hashtext(%s))",
                 (f"studio-oidc:{identity.issuer}:{identity.subject}",))
    row = conn.execute(
        """SELECT id::text FROM studio_pilot.actors
           WHERE identity_issuer = %s AND identity_subject = %s FOR UPDATE""",
        (identity.issuer, identity.subject),
    ).fetchone()
    if row:
        return row["id"]
    existing = conn.execute(
        """SELECT id::text, identity_subject, email_verified_at FROM studio_pilot.actors
           WHERE lower(email) = %s FOR UPDATE""", (identity.email,),
    ).fetchone()
    if existing:
        if existing["identity_subject"] is not None or existing["email_verified_at"] is None:
            raise HTTPException(409, "identity_conflict")
        conn.execute(
            """UPDATE studio_pilot.actors
               SET identity_issuer = %s, identity_subject = %s, email_verified_at = clock_timestamp()
               WHERE id = %s""", (identity.issuer, identity.subject, existing["id"]),
        )
        return existing["id"]
    base = re.sub(r"[^a-z0-9_.-]", "", identity.email.split("@", 1)[0].lower()).lstrip("._-")
    base = (base or "user")[:24]
    if len(base) < 3:
        base = (base + "user")[:24]
    for attempt in range(8):
        alias = base if attempt == 0 else f"{base[:17]}-{secrets.token_hex(3)}"
        if conn.execute("SELECT 1 FROM studio_pilot.actors WHERE name = %s", (alias,)).fetchone():
            continue
        inserted = conn.execute(
            """INSERT INTO studio_pilot.actors
               (name, passphrase_hash, role, email, email_verified_at, identity_issuer, identity_subject)
               VALUES (%s, %s, 'operator', %s, clock_timestamp(), %s, %s)
               ON CONFLICT (name) DO NOTHING RETURNING id::text""",
            (alias, _hash_passphrase(secrets.token_urlsafe(32)), identity.email,
             identity.issuer, identity.subject),
        ).fetchone()
        if inserted:
            return inserted["id"]
    raise HTTPException(409, "identity_conflict")


def install_hosted_auth(app: FastAPI, store: Store, provider: OidcProvider | None, *, mail_mode: str = "capture"):
    def boundary(request: Request):
        return str(request.base_url).rstrip("/")

    @app.get("/api/pilot/auth/config")
    def auth_config():
        return {
            "hosted": provider is not None,
            "provider": provider.name if provider else None,
            "signInUrl": "/api/pilot/auth/start" if provider else None,
            "mailMode": mail_mode,
        }

    @app.get("/api/pilot/auth/start")
    def auth_start(request: Request, next: str = "/"):
        if provider is None:
            raise HTTPException(404, "hosted_disabled")
        if not isinstance(next, str) or not re.fullmatch(r"/[A-Za-z0-9_?&=%./:-]{0,200}", next) or next.startswith("//"):
            next = "/"
        state = secrets.token_urlsafe(32)
        cookie_token = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(48)
        nonce = secrets.token_urlsafe(24)
        expires_at = datetime.now(timezone.utc) + timedelta(minutes=10)
        with store.connect() as conn:
            conn.execute("DELETE FROM studio_pilot.oidc_states WHERE expires_at <= clock_timestamp()")
            conn.execute(
                """INSERT INTO studio_pilot.oidc_states
                   (state_hash, cookie_hash, verifier, nonce, next_path, expires_at)
                   VALUES (%s, %s, %s, %s, %s, %s)""",
                (hashlib.sha256(state.encode()).hexdigest(), hashlib.sha256(cookie_token.encode()).hexdigest(),
                 verifier, nonce, next, expires_at),
            )
        redirect = RedirectResponse(
            provider.authorization_url(redirect_uri=provider.redirect_uri(boundary(request)),
                                       state=state, nonce=nonce, verifier=verifier), status_code=302,
        )
        redirect.set_cookie(
            OIDC_COOKIE, cookie_token, max_age=600, httponly=True, samesite="lax",
            secure=request.url.scheme == "https", path=OIDC_COOKIE_PATH,
        )
        return redirect

    @app.get("/api/pilot/auth/callback")
    async def auth_callback(request: Request, code: str | None = None, state: str | None = None,
                            error: str | None = None):
        if provider is None:
            raise HTTPException(404, "hosted_disabled")
        if error:
            return RedirectResponse("/?auth_error=access_denied", status_code=302)
        cookie_token = request.cookies.get(OIDC_COOKIE)
        if (not code or not state or not cookie_token or len(code) > 4096 or len(state) > 256
                or len(cookie_token) > 256):
            raise HTTPException(400, "invalid_oidc_state")
        state_hash = hashlib.sha256(state.encode()).hexdigest()
        cookie_hash = hashlib.sha256(cookie_token.encode()).hexdigest()
        with store.connect() as conn:
            row = conn.execute(
                """SELECT verifier, nonce, next_path, cookie_hash,
                          expires_at > clock_timestamp() AS valid
                   FROM studio_pilot.oidc_states WHERE state_hash = %s FOR UPDATE""", (state_hash,),
            ).fetchone()
            if (row is None or not row["valid"] or not secrets.compare_digest(row["cookie_hash"], cookie_hash)):
                raise HTTPException(400, "invalid_oidc_state")
            conn.execute("DELETE FROM studio_pilot.oidc_states WHERE state_hash = %s", (state_hash,))
            identity = await provider.exchange_code(
                code, row["verifier"], provider.redirect_uri(boundary(request)), nonce=row["nonce"],
                transport=getattr(app.state, "oidc_transport", None),
            )
            actor_id = resolve_actor(conn, identity)
            target = row["next_path"]
            redirect = RedirectResponse(target, status_code=303)
            _sign_in(conn, actor_id, request, redirect)
            redirect.delete_cookie(OIDC_COOKIE, path=OIDC_COOKIE_PATH)
            return redirect
