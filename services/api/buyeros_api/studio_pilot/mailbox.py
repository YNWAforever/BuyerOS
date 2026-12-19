"""Read-only Gmail companion. Tokens stay in a user-bound encrypted file."""
from __future__ import annotations

import base64
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from email.utils import parseaddr
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import secrets
from urllib.parse import urlencode

import httpx

from .go_setup import _transform
from .records import ROOT

_AUTH = "https://accounts.google.com/o/oauth2/v2/auth"
_TOKEN = "https://oauth2.googleapis.com/token"
_SCOPE = "https://www.googleapis.com/auth/gmail.readonly"
_API = "https://gmail.googleapis.com/gmail/v1/users/me"
_REVOKE = "https://oauth2.googleapis.com/revoke"
_PILOT_HOST = "127.0.0.1:55222"
_LOOPBACK = f"http://{_PILOT_HOST}/"
_CALLBACK = _LOOPBACK + "api/pilot/mailbox/callback"
_EMAIL = re.compile(r"^[^@\s]{1,128}@[^@\s]{1,190}$")


class MailboxError(ValueError):
    pass


@dataclass(frozen=True)
class MailboxConfig:
    client_id: str
    client_secret: str = field(repr=False)
    redirect_uri: str

    @staticmethod
    def protected_file():
        return Path.home() / ".config" / "BuyerOS" / "Studio" / "gmail-client.dpapi"

    @classmethod
    def parse_download(cls, data, project):
        if not isinstance(data, dict) or set(data) not in ({"installed"}, {"web"}):
            raise ValueError("Expected a Google OAuth client file")
        kind, values = next(iter(data.items()))
        if not isinstance(values, dict) or not project or values.get("project_id") != project:
            raise ValueError("Unexpected Google project")
        client_id = values.get("client_id")
        secret = values.get("client_secret")
        if (not isinstance(client_id, str) or not re.fullmatch(r"[\w-]{1,240}\.apps\.googleusercontent\.com", client_id, re.ASCII)
                or not isinstance(secret, str) or not re.fullmatch(r"[!-~]{1,300}", secret)
                or values.get("token_uri") != _TOKEN):
            raise ValueError("Invalid Google OAuth client")
        if kind == "web" and (not isinstance(values.get("redirect_uris"), list) or _CALLBACK not in values["redirect_uris"]):
            raise ValueError("Google web client has no approved local callback")
        return cls(client_id, secret, _LOOPBACK if kind == "installed" else _CALLBACK)

    @classmethod
    def import_download(cls, source: Path, project: str):
        if not source.is_file() or source.is_symlink() or source.stat().st_size > 32_768:
            raise ValueError("Invalid OAuth download")
        raw = source.read_bytes()
        cls.parse_download(json.loads(raw), project)
        destination = cls.protected_file()
        destination.parent.mkdir(parents=True, exist_ok=True)
        encrypted = _transform(raw, protect=True)
        if _transform(encrypted, protect=False) != raw:
            raise ValueError("Failed to verify Windows credential protection")
        with destination.open("xb") as output:
            output.write(encrypted)
        return destination

    @classmethod
    def from_env(cls, host: str):
        if host != _PILOT_HOST or os.environ.get("BUYEROS_GMAIL_OFFLINE") == "1":
            return None
        client_id = os.environ.get("BUYEROS_GMAIL_CLIENT_ID", "").strip()
        client_secret = os.environ.get("BUYEROS_GMAIL_CLIENT_SECRET", "").strip()
        if not client_id and not client_secret and os.name == "nt":
            path = cls.protected_file()
            if path.is_file() and not path.is_symlink():
                if path.stat().st_size > 65_536:
                    raise ValueError("Invalid client")
                raw = _transform(path.read_bytes(), protect=False)
                data = json.loads(raw)
                values = next(iter(data.values()), None) if isinstance(data, dict) else None
                if not isinstance(values, dict):
                    raise ValueError("Invalid client")
                return cls.parse_download(data, values.get("project_id"))
        redirect = os.environ.get("BUYEROS_GMAIL_REDIRECT_URI",
                                  f"http://{host}/api/pilot/mailbox/callback").strip()
        if not client_id or not client_secret:
            return None
        if len(client_id) > 300 or len(client_secret) > 300 or redirect not in (_LOOPBACK, _CALLBACK):
            raise ValueError("Invalid Gmail OAuth configuration")
        return cls(client_id, client_secret, redirect)


class GmailMailbox:
    def __init__(self, config: MailboxConfig | None, *, transport: httpx.MockTransport | None = None,
                 token_dir: Path | None = None, begin_state=None, consume_state=None):
        self.config = config
        self.transport = transport
        self.token_dir = token_dir or (ROOT / "test-results" / "studio-pilot")
        self.begin_state = begin_state
        self.consume_state = consume_state

    def status(self, actor):
        if self.config is None:
            return {"configured": False, "connected": False}
        token = self._load(actor.id)
        return {"configured": True, "connected": token is not None,
                "account": token.get("email") if token else None,
                "lastSync": token.get("lastSync") if token else None}

    def start(self, actor, thread_id=None):
        if self.config is None:
            raise MailboxError("mailbox_not_configured")
        if self.begin_state is None:
            raise MailboxError("mailbox_unavailable")
        verifier = secrets.token_urlsafe(64)
        state = self.begin_state(actor, verifier, datetime.now(timezone.utc) + timedelta(minutes=10), thread_id)
        challenge = base64.urlsafe_b64encode(sha256(verifier.encode()).digest()).decode().rstrip("=")
        query = urlencode({
            "client_id": self.config.client_id, "redirect_uri": self.config.redirect_uri,
            "response_type": "code", "scope": _SCOPE, "access_type": "offline",
            "prompt": "consent", "state": state, "code_challenge": challenge,
            "code_challenge_method": "S256",
        })
        return {"authUrl": _AUTH + "?" + query, "binding": sha256(state.encode()).hexdigest()}

    def finish(self, state, code, binding=None):
        if self.config is None:
            raise MailboxError("mailbox_not_configured")
        if self.consume_state is None or type(state) is not str or type(code) is not str or len(state)>128:
            raise MailboxError("mailbox_state")
        actor_id, verifier, thread_id = self.consume_state(state, binding)
        if not code:
            return thread_id, False
        try:
            tokens = self._exchange({"grant_type": "authorization_code", "code": code,
                                     "code_verifier": verifier, "redirect_uri": self.config.redirect_uri})
        except MailboxError:
            return thread_id, False
        self._save(actor_id, tokens, previous=None)
        return thread_id, True

    def sync(self, actor, contacts):
        token = self._token(actor.id)
        if self._mailbox_email(token) is None:
            profile = self._get(token, "/profile")
            email = profile.get("emailAddress")
            if not _EMAIL.fullmatch(str(email)):
                raise MailboxError("mailbox_response")
            token["email"] = email
            token["lastSync"] = datetime.now(timezone.utc).isoformat()
            self._store(actor.id, token)
        mapping = {}
        for contact in contacts[:500]:
            email = str(contact.get("email", "")).strip().lower()
            buyer = str(contact.get("buyerId", ""))
            if email and buyer and _EMAIL.fullmatch(email):
                mapping[email] = buyer
        listing = self._get(token, "/threads", params={
            "maxResults": 20, "q": "newer_than:30d -in:spam -in:trash", "fields": "threads(id)"})
        result = []
        seen = set()
        for row in listing.get("threads", [])[:20]:
            thread_id = row.get("id")
            if not self._valid_id(thread_id) or thread_id in seen:
                continue
            seen.add(thread_id)
            item = self._latest(token, thread_id)
            if item:
                result.append({**item, "buyerId": mapping.get(item["sender"])})
        token["lastSync"] = datetime.now(timezone.utc).isoformat()
        self._store(actor.id, token)
        return result

    @staticmethod
    def _valid_id(value):
        return isinstance(value, str) and bool(re.fullmatch(r"[\w-]{1,127}", value, re.ASCII))

    def _metadata(self, token, thread_id, message):
        if not self._valid_id(message.get("id")) or set(message.get("labelIds", [])) & {"TRASH","SPAM","SENT","DRAFT"}:
            return None
        headers = self._headers(message)
        name, address = parseaddr(headers.get("from", ""))
        address = address.strip().lower()
        if address == token["email"].lower() or not _EMAIL.fullmatch(address):
            return None
        try:
            received = datetime.fromtimestamp(int(message["internalDate"]) / 1000, timezone.utc)
        except (KeyError, TypeError, ValueError, OverflowError, OSError):
            return None
        now = datetime.now(timezone.utc)
        if not now - timedelta(days=30) <= received <= now + timedelta(minutes=5):
            return None
        return dict(threadId=thread_id, messageId=message["id"], sender=address, senderName=name.strip()[:160],
                    subject=headers.get("subject","")[:500],
                    receivedAt=received.isoformat(timespec="milliseconds").replace("+00:00","Z"))

    def _latest(self, token, thread_id):
        detail = self._get(token, f"/threads/{thread_id}", params={
            "format":"metadata", "metadataHeaders":["From","Subject","Date"],
            "fields":"id,messages(id,labelIds,internalDate,payload(headers))"})
        if detail.get("id") != thread_id:
            raise MailboxError("mailbox_thread")
        items = (self._metadata(token, thread_id, message) for message in detail.get("messages", []))
        return max(filter(None, items), key=lambda item: item["receivedAt"], default=None)

    def thread(self, actor, item):
        thread_id, message_id = item.get("threadId"), item.get("messageId")
        if not self._valid_id(thread_id) or not self._valid_id(message_id):
            raise MailboxError("mailbox_thread")
        token = self._token(actor.id)
        if not self._mailbox_email(token):
            raise MailboxError("mailbox_reauthorize")
        latest = self._latest(token, thread_id)
        if not latest or any(item.get(key) != value for key, value in latest.items()):
            raise MailboxError("mailbox_thread")
        message = self._get(token, f"/messages/{message_id}", params={"format":"full"})
        if message.get("threadId") != thread_id or self._metadata(token, thread_id, message) != latest:
            raise MailboxError("mailbox_thread")
        text = self._message_text(message.get("payload", {})) or message.get("snippet", "")
        if not isinstance(text, str) or not text.strip():
            raise MailboxError("mailbox_thread")
        return {**latest, "text": text[:4000]}

    def disconnect(self, actor, *, revoke_project=False):
        token = self._load(actor.id)
        revoked = False
        if revoke_project and token:
            try:
                with httpx.Client(transport=self.transport, timeout=8, follow_redirects=False,
                                  trust_env=False) as client:
                    response = client.post(_REVOKE, data={"token": token.get("refreshToken") or token["accessToken"]})
                    revoked = response.status_code == 200
            except httpx.HTTPError:
                pass
        path = self._path(actor.id)
        try:
            path.unlink()
        except FileNotFoundError:
            pass
        return {"connected": False, "revoked": revoked}

    def _token(self, actor_id):
        if self.config is None:
            raise MailboxError("mailbox_not_configured")
        token = self._load(actor_id)
        if token is None:
            raise MailboxError("mailbox_disconnected")
        expiry = token.get("expiresAt")
        try:
            expires = datetime.fromisoformat(expiry)
        except (TypeError, ValueError):
            raise MailboxError("mailbox_reauthorize") from None
        if expires <= datetime.now(timezone.utc) + timedelta(seconds=60):
            refresh = token.get("refreshToken")
            if not isinstance(refresh, str) or not refresh:
                raise MailboxError("mailbox_reauthorize")
            fresh = self._exchange({"grant_type": "refresh_token", "refresh_token": refresh})
            self._save(actor_id, fresh, previous=token)
            token = self._load(actor_id)
        return token

    def _exchange(self, values):
        assert self.config is not None
        data = {"client_id": self.config.client_id, "client_secret": self.config.client_secret, **values}
        try:
            with httpx.Client(transport=self.transport, timeout=15, follow_redirects=False, trust_env=False) as client:
                response = client.post(_TOKEN, data=data, headers={"Accept": "application/json"})
            if response.status_code != 200 or len(response.content) > 100_000:
                raise MailboxError("mailbox_oauth")
            body = response.json()
            access = body["access_token"]
            expires = body["expires_in"]
            if not isinstance(access, str) or not access or type(expires) not in (int, float) or not 0 < expires <= 86400:
                raise MailboxError("mailbox_oauth")
            if body.get("scope") != _SCOPE:
                raise MailboxError("mailbox_scope")
            return {"accessToken": access,
                    "refreshToken": body.get("refresh_token") if isinstance(body.get("refresh_token"), str) else None,
                    "expiresAt": (datetime.now(timezone.utc) + timedelta(seconds=expires)).isoformat()}
        except MailboxError:
            raise
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            raise MailboxError("mailbox_oauth") from None

    def _get(self, token, suffix, params=None):
        try:
            with httpx.Client(transport=self.transport, timeout=15, follow_redirects=False, trust_env=False) as client:
                response = client.get(_API + suffix, params=params,
                                      headers={"Authorization": "Bearer " + token["accessToken"],
                                               "Accept": "application/json", "User-Agent": "BuyerOS-Mailbox/1.0"})
            if response.status_code == 401:
                raise MailboxError("mailbox_reauthorize")
            if response.status_code != 200 or len(response.content) > 2_000_000:
                raise MailboxError("mailbox_unavailable")
            value = response.json()
            if type(value) is not dict:
                raise MailboxError("mailbox_response")
            return value
        except MailboxError:
            raise
        except (httpx.HTTPError, ValueError):
            raise MailboxError("mailbox_unavailable") from None

    @staticmethod
    def _headers(message):
        result = {}
        for item in (message.get("payload", {}).get("headers", []) if type(message) is dict else []):
            if type(item) is dict and type(item.get("name")) is str:
                result[str(item["name"]).lower()] = str(item.get("value", ""))
        return result

    @classmethod
    def _message_text(cls, payload):
        if type(payload) is not dict or payload.get("filename") or payload.get("body", {}).get("attachmentId"):
            return ""
        if payload.get("mimeType") == "text/plain":
            value = payload.get("body", {}).get("data")
            if isinstance(value, str):
                try:
                    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4)).decode("utf-8", "replace")
                except ValueError:
                    return ""
        for part in payload.get("parts", []):
            text = cls._message_text(part)
            if text:
                return text
        return ""

    @staticmethod
    def _mailbox_email(token):
        value = token.get("email")
        return value if isinstance(value, str) and _EMAIL.fullmatch(value) else None

    def _path(self, actor_id):
        if self.token_dir.is_symlink():
            raise MailboxError("mailbox_storage")
        self.token_dir.mkdir(parents=True, exist_ok=True)
        if not re.fullmatch(r"[0-9a-f-]{36}", actor_id):
            raise MailboxError("mailbox_storage")
        return self.token_dir / f"gmail-{actor_id}.dpapi"

    def _load(self, actor_id):
        try:
            return json.loads(_transform(self._path(actor_id).read_bytes(), protect=False))
        except (OSError, ValueError, TypeError, KeyError):
            return None

    def _store(self, actor_id, token):
        path = self._path(actor_id)
        temp = path.with_suffix(".tmp")
        temp.write_bytes(_transform(json.dumps(token, separators=(",", ":")).encode(), protect=True))
        temp.replace(path)

    def _save(self, actor_id, fresh, previous):
        if not fresh.get("refreshToken") and previous and previous.get("refreshToken"):
            fresh["refreshToken"] = previous["refreshToken"]
        for key in ("email", "lastSync"):
            if previous and previous.get(key) and not fresh.get(key):
                fresh[key] = previous[key]
        self._store(actor_id, fresh)
