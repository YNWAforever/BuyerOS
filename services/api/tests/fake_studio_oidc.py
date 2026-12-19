"""Local-only fake OIDC provider for an end-to-end hosted sign-in browser check."""
import argparse
import base64
from html import escape
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import secrets
import time
from urllib.parse import parse_qs, quote, urlsplit

from cryptography.hazmat.primitives.asymmetric import rsa
import jwt


parser = argparse.ArgumentParser()
parser.add_argument("--port", type=int, default=55225)
parser.add_argument("--client-id", default="buyeros-local-hosted")
args = parser.parse_args()
ISSUER = f"http://127.0.0.1:{args.port}"
KEYS = {}
USERS = {
    "owner": {"sub": "qa-owner-sub", "email": "qa-owner@example.test", "name": "QA Owner"},
    "colleague": {"sub": "qa-colleague-sub", "email": "qa-colleague@example.test", "name": "QA Colleague"},
}


def handle_get(handler):
    parsed = urlsplit(handler.path)
    query = parse_qs(parsed.query)
    if parsed.path == "/healthz":
        return reply(handler, 200, b'{"ok":true}', "application/json")
    if parsed.path == "/jwks.json":
        return reply(handler, 200, json.dumps({"keys": list(KEYS.values())}).encode(), "application/json")
    if parsed.path == "/authorize":
        redirect_uri = query.get("redirect_uri", [""])[0]
        state = query.get("state", [""])[0]
        nonce = query.get("nonce", [""])[0]
        challenge = query.get("code_challenge", [""])[0]
        if not redirect_uri.startswith("http://127.0.0.1:55224/") or not state or not nonce or not challenge:
            return reply(handler, 400, b'Invalid authorization request', "text/plain")
        hidden = "".join(
            f'<input type="hidden" name="{name}" value="{escape(value)}">'
            for name, value in (("redirect_uri", redirect_uri), ("state", state),
                                ("nonce", nonce), ("challenge", challenge))
        )
        buttons = "".join(
            f'<button name="user" value="{key}">Continue as {escape(user["name"])}</button>'
            for key, user in USERS.items()
        )
        html = (
            '<!doctype html><meta charset="utf-8"><title>QA SSO</title><main>'
            '<h1>QA Single Sign-On</h1><p>Local-only provider for hosted sign-in tests.</p>'
            f'<form method="post" action="/approve">{hidden}{buttons}</form></main>'
        )
        return reply(handler, 200, html.encode(), "text/html; charset=utf-8")
    return reply(handler, 404, b'{"error":"not_found"}', "application/json")


def handle_post(handler):
    length = min(int(handler.headers.get("content-length", "0")), 64000)
    form = parse_qs(handler.rfile.read(length).decode())
    if handler.path == "/approve":
        user_key = form.get("user", [""])[0]
        user = USERS.get(user_key)
        redirect_uri = form.get("redirect_uri", [""])[0]
        state = form.get("state", [""])[0]
        nonce = form.get("nonce", [""])[0]
        challenge = form.get("challenge", [""])[0]
        if user is None or not redirect_uri.startswith("http://127.0.0.1:55224/") or not state or not nonce:
            return reply(handler, 400, b'Invalid approval', "text/plain")
        code = secrets.token_urlsafe(24)
        CODES[code] = {"user": user, "redirect_uri": redirect_uri, "nonce": nonce, "challenge": challenge}
        handler.send_response(302)
        handler.send_header("Location", f"{redirect_uri}?code={quote(code)}&state={quote(state)}")
        handler.send_header("Content-Length", "0")
        handler.end_headers()
        return
    if handler.path == "/token":
        code = form.get("code", [""])[0]
        record = CODES.pop(code, None)
        if record is None:
            return reply(handler, 400, b'{"error":"invalid_grant"}', "application/json")
        verifier = form.get("code_verifier", [""])[0]
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
        if (challenge != record["challenge"] or form.get("client_id", [""])[0] != args.client_id
                or form.get("redirect_uri", [""])[0] != record["redirect_uri"]):
            return reply(handler, 400, b'{"error":"invalid_grant"}', "application/json")
        now = int(time.time())
        user = record["user"]
        id_token = jwt.encode(
            {"iss": ISSUER, "sub": user["sub"], "aud": args.client_id, "exp": now + 300, "iat": now,
             "nonce": record["nonce"], "email": user["email"], "email_verified": True},
            PRIVATE_KEY, algorithm="RS256", headers={"kid": "local-qa"},
        )
        return reply(handler, 200, json.dumps({"id_token": id_token, "token_type": "Bearer"}).encode(), "application/json")
    return reply(handler, 404, b'{"error":"not_found"}', "application/json")


def reply(handler, status, body, content_type):
    handler.send_response(status)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Cache-Control", "no-store")
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        handle_get(self)

    def do_POST(self):
        handle_post(self)


PRIVATE_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
PUBLIC = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(PRIVATE_KEY.public_key()))
PUBLIC.update({"kid": "local-qa", "alg": "RS256", "use": "sig"})
KEYS["local-qa"] = PUBLIC
CODES = {}
ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()
