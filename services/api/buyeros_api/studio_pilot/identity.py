"""Local synthetic accounts and opaque, revocable Studio pilot sessions."""

import hashlib
import json
import os
import re
import secrets
import time
import uuid
from typing import Literal

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, Field
import psycopg
import jwt

from ..api.auth import AuthError
from ..api.jwks import JwksError, JwksKeyCache
from ..api.verifier import TokenVerifier
from .records import require_member

from .store import Actor, Store


COOKIE_NAME = "studio_pilot_session"
_PATH = "/api/pilot"
_LIFETIME = 12 * 60 * 60


class _Body(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class _Credentials(_Body):
    name: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$")
    passphrase: str = Field(min_length=8, max_length=128, repr=False)


class _Registration(_Credentials):
    role: Literal["operator", "viewer"]
    email: str | None = Field(default=None, max_length=320)


class _Recovery(_Credentials):
    code: str = Field(min_length=32, max_length=128, repr=False)


class _Confirm(_Body):
    passphrase: str = Field(min_length=8, max_length=128, repr=False)


class _Link(_Confirm):
    proof: str = Field(min_length=24, max_length=16384, repr=False)


def identity_verifier():
    issuer = os.environ.get("STUDIO_PILOT_IDENTITY_ISSUER", "")
    keys = os.environ.get("STUDIO_PILOT_IDENTITY_JWKS", "")
    if not issuer.startswith("https://") or not keys:
        return None
    document = json.loads(keys)

    async def local_keys():
        return document

    audience = "buyeros-studio-pilot"
    cache = JwksKeyCache(local_keys)
    verifier = TokenVerifier(cache, issuer=issuer, audience=audience)

    async def verify(proof: str, nonce: str):
        try:
            principal = await verifier.verify(proof)
            key = await cache.get_key(jwt.get_unverified_header(proof)["kid"])
            claims = jwt.decode(proof, key, algorithms=["RS256"], issuer=issuer, audience=audience)
            email = claims.get("email")
            if (not isinstance(email, str) or not re.fullmatch(r"[^@\s]{1,128}@[^@\s]{1,190}", email)
                    or claims.get("email_verified") is not True or claims.get("nonce") != nonce
                    or claims.get("aud") != audience or type(claims.get("iat")) is not int
                    or not 0 <= time.time() - claims["iat"] <= 300):
                raise AuthError("Unverified email")
            return principal, email.lower()
        except (AuthError, JwksError, jwt.PyJWTError, ValueError, TypeError, KeyError):
            raise HTTPException(403, "unverified_identity") from None

    return verify


def _body(model: type[_Body]):
    # Default validation errors can echo the input, including a passphrase.
    async def parse(request: Request):
        try:
            return model.model_validate(await request.json())
        except (ValueError, RecursionError):
            raise HTTPException(422, "invalid_request") from None

    return parse


def _derive(passphrase: str, salt: bytes) -> bytes:
    return hashlib.scrypt(
        passphrase.encode(), salt=salt, n=2**15, r=8, p=3, maxmem=64 * 1024**2, dklen=32,
    )


def _hash_passphrase(passphrase: str) -> bytes:
    salt = secrets.token_bytes(16)
    return salt + _derive(passphrase, salt)


def _verify_passphrase(passphrase: str, stored: bytes | None) -> bool:
    # Unknown aliases also incur the full scrypt cost.
    encoded = stored or bytes(48)
    return secrets.compare_digest(_derive(passphrase, encoded[:16]), encoded[16:]) and stored is not None


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def require_actor(request: Request, store: Store) -> Actor:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        raise HTTPException(401, "unauthenticated")
    return store.actor_for_session(_token_hash(token))


def _revoke(conn, request: Request) -> None:
    token = request.cookies.get(COOKIE_NAME)
    if token:
        conn.execute("DELETE FROM studio_pilot.sessions WHERE token_hash = %s", (_token_hash(token),))


def _sign_in(conn, actor_id, request: Request, response: Response) -> None:
    _revoke(conn, request)
    token = secrets.token_urlsafe(32)
    conn.execute(
        """INSERT INTO studio_pilot.sessions
           (token_hash, actor_id, expires_at, created_at, last_seen_at, user_agent)
           VALUES (%s, %s, clock_timestamp() + make_interval(secs => %s),
                   clock_timestamp(), clock_timestamp(), %s)""",
        (_token_hash(token), actor_id, _LIFETIME,
         (request.headers.get("user-agent", "") or "")[:300]),
    )
    response.set_cookie(
        COOKIE_NAME, token, max_age=_LIFETIME, httponly=True, samesite="strict",
        secure=request.url.scheme == "https", path=_PATH,
    )


def install_identity(app: FastAPI, store: Store, *, mailer=None, hosted: bool = False) -> None:
    verify = identity_verifier()

    def require_local():
        if hosted:
            raise HTTPException(403, "hosted_identity_required")

    def confirm(conn, actor, passphrase):
        row = conn.execute(
            """SELECT a.passphrase_hash FROM studio_pilot.actors a
               JOIN studio_pilot.sessions s ON s.actor_id = a.id
               WHERE a.id = %s AND s.token_hash = %s AND s.expires_at > clock_timestamp()
               FOR UPDATE OF a""", (actor.id, actor._session_hash),
        ).fetchone()
        if not _verify_passphrase(passphrase, row["passphrase_hash"] if row else None):
            raise HTTPException(403, "confirmation_failed")

    @app.get(f"{_PATH}/identity")
    def identity(request: Request):
        actor = require_actor(request, store)
        require_member(actor)
        with store.connect() as conn:
            row = conn.execute(
                """SELECT email_verified_at IS NOT NULL AS verified, recovery_hash IS NOT NULL AS recovery
                   FROM studio_pilot.actors WHERE id = %s""", (actor.id,),
            ).fetchone()
        return {**row, "linkEnabled": bool(verify), "nonce": _token_hash("link:" + actor._session_hash) if verify else None}

    @app.post(f"{_PATH}/identity/link")
    async def link(request: Request, body: _Link = Depends(_body(_Link))):
        require_local()
        actor = require_actor(request, store)
        require_member(actor)
        if not verify:
            raise HTTPException(403, "identity_disabled")
        principal, email = await verify(body.proof, _token_hash("link:" + actor._session_hash))
        with store.connect() as conn:
            confirm(conn, actor, body.passphrase)
            try:
                linked = conn.execute(
                    """UPDATE studio_pilot.actors SET identity_issuer = %s, identity_subject = %s,
                              email = %s, email_verified_at = clock_timestamp()
                       WHERE id = %s AND identity_subject IS NULL""",
                    (principal.issuer, principal.subject, email, actor.id),
                )
            except psycopg.errors.UniqueViolation:
                raise HTTPException(409, "identity_bound") from None
            if linked.rowcount != 1:
                raise HTTPException(409, "identity_bound")
        return {"verified": True}

    @app.post(f"{_PATH}/identity/recovery")
    def issue_code(request: Request, body: _Confirm = Depends(_body(_Confirm))):
        require_local()
        actor = require_actor(request, store)
        require_member(actor)
        code = secrets.token_urlsafe(32)
        with store.connect() as conn:
            confirm(conn, actor, body.passphrase)
            store._scope(conn, actor.id, actor.workspace_id)
            conn.execute("UPDATE studio_pilot.actors SET recovery_hash = %s WHERE id = %s",
                         (_token_hash(code), actor.id))
            actor_email = conn.execute(
                "SELECT email, email_verified_at IS NOT NULL AS verified FROM studio_pilot.actors WHERE id = %s",
                (actor.id,),
            ).fetchone()
            delivery = None
            if mailer is not None and actor_email["verified"] and actor_email["email"]:
                delivery = mailer.queue_recovery(
                    conn, workspace_id=actor.workspace_id, actor_id=actor.id,
                    recipient=actor_email["email"], code=code,
                )
        return {"code": code if delivery is None or mailer.config.mode == "capture" else None,
                "delivery": delivery}

    @app.get(f"{_PATH}/identity/sessions")
    def identity_sessions(request: Request):
        actor = require_actor(request, store)
        require_member(actor)
        return {"items": store.sessions(actor)}

    @app.delete(f"{_PATH}/identity/sessions/{{session_id}}")
    def identity_session_revoke(request: Request, response: Response, session_id: str):
        actor = require_actor(request, store)
        require_member(actor)
        try:
            normalized = str(uuid.UUID(session_id))
        except (ValueError, TypeError, AttributeError):
            raise HTTPException(422, "invalid_session") from None
        result = store.revoke_session(actor, normalized)
        if result["current"]:
            response.delete_cookie(COOKIE_NAME, path=_PATH, httponly=True, samesite="strict")
        return result

    @app.post(f"{_PATH}/identity/sessions/revoke-others")
    def identity_sessions_revoke_others(request: Request):
        actor = require_actor(request, store)
        require_member(actor)
        return store.revoke_other_sessions(actor)

    @app.post(f"{_PATH}/recover")
    def recover(request: Request, response: Response, body: _Recovery = Depends(_body(_Recovery))):
        require_local()
        hashed = _hash_passphrase(body.passphrase)
        with store.connect() as conn:
            row = conn.execute(
                """UPDATE studio_pilot.actors SET recovery_hash = NULL, passphrase_hash = %s
                   WHERE name = %s AND recovery_hash = %s RETURNING id""",
                (hashed, body.name.lower(), _token_hash(body.code)),
            ).fetchone()
            if not row:
                raise HTTPException(401, "invalid_recovery")
            conn.execute("DELETE FROM studio_pilot.sessions WHERE actor_id = %s", (row["id"],))
            conn.execute("DELETE FROM studio_pilot.gmail_oauth_states WHERE actor_id = %s", (row["id"],))
        response.delete_cookie(COOKIE_NAME, path=_PATH, httponly=True, samesite="strict")
        return {"ok": True}

    @app.post(f"{_PATH}/register")
    def register(request: Request, response: Response, body: _Registration = Depends(_body(_Registration))):
        require_local()
        hashed = _hash_passphrase(body.passphrase)
        email = (body.email or "").strip().lower() or None
        if email is not None and not re.fullmatch(r"[^@\s]{1,128}@[^@\s]{1,190}", email):
            raise HTTPException(422, "invalid_email")
        with store.connect() as conn:
            try:
                row = conn.execute(
                    """INSERT INTO studio_pilot.actors (name, passphrase_hash, role, email)
                       VALUES (%s, %s, %s, %s) ON CONFLICT (name) DO NOTHING RETURNING id""",
                    (body.name.lower(), hashed, body.role, email),
                ).fetchone()
            except psycopg.errors.UniqueViolation:
                raise HTTPException(409, "email_taken") from None
            if row is None:
                raise HTTPException(409, "name_taken")
            _sign_in(conn, row["id"], request, response)
        return {"ok": True}

    @app.post(f"{_PATH}/login")
    def login(request: Request, response: Response, body: _Credentials = Depends(_body(_Credentials))):
        require_local()
        with store.connect() as conn:
            row = conn.execute(
                "SELECT id, passphrase_hash FROM studio_pilot.actors WHERE name = %s FOR UPDATE",
                (body.name.lower(),),
            ).fetchone()
            if not _verify_passphrase(body.passphrase, row["passphrase_hash"] if row else None):
                raise HTTPException(401, "invalid_credentials")
            _sign_in(conn, row["id"], request, response)
        return {"ok": True}

    @app.post(f"{_PATH}/logout")
    def logout(request: Request, response: Response, body: _Body = Depends(_body(_Body))):
        with store.connect() as conn:
            _revoke(conn, request)
        response.delete_cookie(COOKIE_NAME, path=_PATH, httponly=True, samesite="strict")
        return {"ok": True}
