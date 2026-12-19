import base64
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import parse_qs, urlparse

import httpx
import pytest

from buyeros_api.studio_pilot.mailbox import GmailMailbox, MailboxConfig, MailboxError


ACTOR = SimpleNamespace(id="5f0bfb7a-a660-4af6-a1d6-7fe6046cfec4")
RECEIVED = (datetime.now(timezone.utc) - timedelta(hours=1)).replace(microsecond=0)
STAMP = str(int(RECEIVED.timestamp() * 1000))


def gmail_body(text):
    return base64.urlsafe_b64encode(text.encode()).decode().rstrip("=")


def transport(calls):
    def answer(request):
        calls.append((str(request.url), request.headers.get("authorization")))
        path = request.url.path
        if path == "/token":
            return httpx.Response(200, json={"access_token": "access-secret", "refresh_token": "refresh-secret",
                                             "expires_in": 3600, "scope": "https://www.googleapis.com/auth/gmail.readonly"})
        if path == "/revoke":
            return httpx.Response(200, json={})
        assert request.headers["authorization"] == "Bearer access-secret"
        if path.endswith("/profile"):
            return httpx.Response(200, json={"emailAddress": "Me@Example.com"})
        if path.endswith("/threads"):
            return httpx.Response(200, json={"threads": [{"id": "thread-1"}]})
        if path.endswith("/threads/thread-1") and request.url.params.get("format") == "metadata":
            return httpx.Response(200, json={"id": "thread-1", "messages": [{
                "id": "message-1", "internalDate": STAMP, "payload": {"headers": [
                    {"name": "From", "value": "Buyer <buyer@example.com>"},
                    {"name": "Subject", "value": "Samples and pricing"},
                ]},
            }]})
        if path.endswith("/messages/message-1") and request.url.params.get("format") == "full":
            return httpx.Response(200, json={"id": "message-1", "threadId": "thread-1",
                "internalDate": STAMP,
                "payload": {"mimeType": "text/plain", "headers": [
                    {"name": "From", "value": "Buyer <buyer@example.com>"},
                    {"name": "Subject", "value": "Samples and pricing"},
                ], "body": {"data": gmail_body("The samples were well received. Please quote 2kg packs.")}},
            })
        return httpx.Response(404)
    return httpx.MockTransport(answer)


def mailbox(tmp_path, configured=True):
    calls = []
    pending = {}
    consumed = []

    def begin(actor, verifier, expires_at, thread_id):
        state = "state-value-1234567890"
        pending[state] = (actor.id, verifier, expires_at)
        return state

    def consume(state, binding):
        consumed.append(state)
        row = pending.pop(state, None)
        if not row or row[2] <= datetime.now(timezone.utc):
            raise MailboxError("mailbox_state")
        return row[0], row[1], None

    config = MailboxConfig("client-id", "client-secret",
                           "http://127.0.0.1:55222/api/pilot/mailbox/callback") if configured else None
    return GmailMailbox(config, transport=transport(calls), token_dir=tmp_path,
                        begin_state=begin, consume_state=consume), calls, pending, consumed


def test_unconfigured_mailbox_is_explicitly_unavailable(tmp_path):
    box, _, _, _ = mailbox(tmp_path, configured=False)
    assert box.status(ACTOR) == {"configured": False, "connected": False}
    with pytest.raises(MailboxError, match="mailbox_not_configured"):
        box.start(ACTOR)


def test_google_download_is_pinned_to_local_project_and_callback(tmp_path, monkeypatch):
    for key in ("BUYEROS_GMAIL_CLIENT_ID", "BUYEROS_GMAIL_CLIENT_SECRET", "BUYEROS_GMAIL_REDIRECT_URI"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setattr(MailboxConfig, "protected_file", staticmethod(lambda: tmp_path / "client.dpapi"))
    monkeypatch.delenv("BUYEROS_GMAIL_OFFLINE", raising=False)
    host = "127.0.0.1:55222"
    url = f"http://{host}/api/pilot/mailbox/callback"
    data = dict(project_id="test-project", client_id="123-sample.apps.googleusercontent.com",
                client_secret="test-secret", redirect_uris=[url], token_uri="https://oauth2.googleapis.com/token")
    source = tmp_path / "download.json"
    source.write_text(json.dumps({"web": data}))
    with pytest.raises(ValueError):
        MailboxConfig.import_download(source, "wrong-project")
    assert MailboxConfig.from_env(host) is None
    protected = MailboxConfig.import_download(source, "test-project")
    assert b"test-secret" not in protected.read_bytes()
    assert MailboxConfig.from_env(host).redirect_uri == url
    assert "test-secret" not in repr(MailboxConfig.from_env(host))
    assert MailboxConfig.from_env("127.0.0.1:55224") is None
    with pytest.raises(FileExistsError):
        MailboxConfig.import_download(source, "test-project")
    for invalid in ({"web": data | {"redirect_uris": ["https://example.org"]}},
                    {"installed": data | {"client_secret": ""}}, {"type": "service_account"}):
        with pytest.raises(ValueError):
            MailboxConfig.parse_download(invalid, "test-project")
    assert MailboxConfig.parse_download({"installed": data}, "test-project").redirect_uri == "http://127.0.0.1:55222/"


def test_environment_cannot_redirect_google_to_another_service(monkeypatch):
    monkeypatch.setenv("BUYEROS_GMAIL_CLIENT_ID", "local")
    monkeypatch.setenv("BUYEROS_GMAIL_CLIENT_SECRET", "test-secret")
    monkeypatch.setenv("BUYEROS_GMAIL_REDIRECT_URI", "https://example.org")
    with pytest.raises(ValueError):
        MailboxConfig.from_env("127.0.0.1:55222")


def test_oauth_state_and_pkce_are_one_time_and_tokens_are_encrypted(tmp_path):
    box, calls, pending, consumed = mailbox(tmp_path)
    result = box.start(ACTOR)
    query = parse_qs(urlparse(result["authUrl"]).query)
    assert query["scope"] == ["https://www.googleapis.com/auth/gmail.readonly"]
    assert query["code_challenge_method"] == ["S256"]
    assert query["state"] == ["state-value-1234567890"]
    assert consumed == []
    box.finish("state-value-1234567890", "code-one")
    assert consumed == ["state-value-1234567890"]
    assert box.status(ACTOR)["connected"] is True
    token_files = list(Path(tmp_path).glob("*.dpapi"))
    assert len(token_files) == 1
    assert b"access-secret" not in token_files[0].read_bytes()
    with pytest.raises(MailboxError, match="mailbox_state"):
        box.finish("state-value-1234567890", "code-two")
    assert all("access-secret" not in str(call) for call in calls)


def test_sync_reads_headers_only_and_matches_exact_confirmed_email(tmp_path):
    box, calls, _, _ = mailbox(tmp_path)
    box.start(ACTOR)
    box.finish("state-value-1234567890", "code-one")
    items = box.sync(ACTOR, [{"buyerId": "B01", "email": "buyer@example.com"}])
    assert items == [{
        "threadId": "thread-1", "sender": "buyer@example.com", "senderName": "Buyer",
        "subject": "Samples and pricing", "receivedAt": RECEIVED.isoformat(timespec="milliseconds").replace("+00:00", "Z"),
        "buyerId": "B01", "messageId": "message-1",
    }]
    assert all("format=full" not in url for url, _ in calls)
    assert box.sync(ACTOR, [{"buyerId": "B01", "email": "Buyer@Example.com"}])[0]["buyerId"] == "B01"


def test_message_body_is_read_only_on_explicit_thread_open(tmp_path):
    box, _, _, _ = mailbox(tmp_path)
    box.start(ACTOR)
    box.finish("state-value-1234567890", "code-one")
    item = box.sync(ACTOR, [{"buyerId":"B01","email":"buyer@example.com"}])[0]
    with pytest.raises(MailboxError):
        box.thread(ACTOR, item | {"sender":"other@example.com"})
    with pytest.raises(MailboxError):
        box.thread(ACTOR, item | {"messageId":"message-2"})
    message = box.thread(ACTOR, item)
    assert message["text"] == "The samples were well received. Please quote 2kg packs."
    assert message["sender"] == "buyer@example.com"
    assert message["subject"] == "Samples and pricing"


def test_disconnect_removes_the_local_credential(tmp_path):
    box, calls, _, _ = mailbox(tmp_path)
    box.start(ACTOR)
    box.finish("state-value-1234567890", "code-one")
    box.disconnect(ACTOR, revoke_project=True)
    assert box.status(ACTOR)["connected"] is False
    assert not list(Path(tmp_path).glob("*.dpapi"))
    assert any(url.endswith("/revoke") for url, _ in calls)


def test_local_disconnect_leaves_other_project_clients_alone(tmp_path):
    box, calls, _, _ = mailbox(tmp_path)
    box.start(ACTOR)
    box.finish("state-value-1234567890", "code-one")
    assert not box.disconnect(ACTOR)["connected"]
    assert not box.status(ACTOR)["connected"]
    assert not any(url.endswith("/revoke") for url, _ in calls)
