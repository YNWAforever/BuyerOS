"""Only fictional admissions and in-process HTTP exchanges."""
import hashlib
import json
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import httpx
import pytest
from pydantic import BaseModel, ConfigDict

from buyeros_api.studio_pilot.go_transport import (
    GoAdmission, GoReceipt, GoScope, GoTransport, GoTransportError, _MODEL, payload_digest,
)


class Plan(BaseModel):
    model_config = ConfigDict(extra="forbid")
    count: int


class Writing(BaseModel):
    model_config = ConfigDict(extra="forbid")
    draft: str


PLANNER = dict(purpose="planner", thread_id="private-thread", turn_id="private-turn",
               context={"instruction": "第二間先"}, response_model=Plan)
WRITER = dict(PLANNER, purpose="writer", context={"evidence": ["Sample"]}, response_model=Writing)


def test_no_implicit_admission():
    with pytest.raises(GoTransportError, match="disabled"):
        GoTransport().complete(**PLANNER)


def reply(content='{"count":2}'):
    return {
        "id": "reply-123", "model": _MODEL,
        "choices": [{"finish_reason": "stop", "index": 0,
                     "message": {"role": "assistant", "content": content}}],
        "usage": {"prompt_tokens": 417, "completion_tokens": 11, "total_tokens": 428,
                  "cost": 0, "opencode": {"billing_source": "go"}},
    }


class Server:
    """Preapprove fixed projections. A claimed or unknown slot stays occupied."""

    def __init__(self):
        self.scope = GoScope(workspace_id="ws", project_id="project", brand_id="brand",
                             actor_id="seller", role="operator", account="fictional", market="GB",
                             languages=frozenset({"zh-HK", "en"}), policy_sha256="a" * 64)
        self.approvals = {}
        self.slots = {}
        self.requests = []
        self.events = []
        self.active = True
        self.response = httpx.Response(200, json=reply())
        self.authorize(PLANNER)
        self.authorize(WRITER)

    def authorize(self, call):
        purpose = call["purpose"]
        self.approvals[purpose] = GoAdmission(
            scope=self.scope, thread_id=call["thread_id"], turn_id=call["turn_id"], purpose=purpose,
            payload_sha256=payload_digest(purpose=purpose, context=call["context"],
                                          response_model=call["response_model"]),
            verified_at=datetime.now(timezone.utc) - timedelta(minutes=1),
            expires_at=datetime.now(timezone.utc) + timedelta(minutes=5),
            region="global", account_verified=True, route_verified=True, workload_approved=True,
            policy_approved=True, allowance_verified=True, balance_fallback=False, rate_allowed=True,
            liability_micros=100_000, reserved_micros=100_000,
        )

    def admit(self, *, thread_id, turn_id, purpose):
        return self.approvals.get(purpose)

    def current(self, admission):
        self.events.append("current")
        return self.active and admission == self.approvals[admission.purpose]

    def claim(self, admission):
        self.events.append("claim")
        if admission.key in self.slots:
            return self.slots[admission.key]
        self.slots[admission.key] = None
        return "claimed"

    def credential(self, admission):
        self.events.append("credential")
        return "dummy-only"

    def finish(self, admission, receipt):
        self.events.append("received" if receipt else "unknown")
        self.slots[admission.key] = receipt
        return receipt

    def handle(self, request):
        self.events.append("post")
        self.requests.append(request)
        return self.response

    def client(self):
        return GoTransport(bindings=self, transport=httpx.MockTransport(self.handle))


@pytest.fixture
def server():
    return Server()


@pytest.mark.parametrize("change", [
    {"thread_id": "other"}, {"turn_id": "other"}, {"purpose": "writer"}, {"payload_sha256": "0" * 64},
    {"expires_at": datetime(2000, 1, 1, tzinfo=timezone.utc)}, {"expires_at": datetime(2099, 1, 1)},
    {"verified_at": datetime(2099, 1, 1, tzinfo=timezone.utc)},
    {"account_verified": False}, {"route_verified": False}, {"region": "local"},
    {"workload_approved": False}, {"policy_approved": False}, {"allowance_verified": 1},
    {"balance_fallback": True}, {"balance_fallback": None}, {"rate_allowed": False},
    {"reserved_micros": 0}, {"reserved_micros": 99_999}, {"liability_micros": 0},
])
def test_invalid_approval_never_claims_or_reads_a_key(server, change):
    server.approvals["planner"] = replace(server.approvals["planner"], **change)
    with pytest.raises(GoTransportError):
        server.client().complete(**PLANNER)
    assert server.events == []


@pytest.mark.parametrize("change", [
    {"workspace_id": "other"}, {"project_id": "other"}, {"brand_id": "other"},
    {"actor_id": "other"}, {"account": "other"}, {"market": "US"},
    {"policy_sha256": "b" * 64}, {"languages": frozenset({"en"})},
])
def test_foreign_scope_never_claims_or_reads_a_key(server, change):
    server.scope = replace(server.scope, **change)
    with pytest.raises(GoTransportError):
        server.client().complete(**PLANNER)
    assert server.events == []


@pytest.mark.parametrize("change", [
    {"role": "viewer"}, {"role": "owner"}, {"workspace_id": ""},
    {"languages": frozenset({"fr"})}, {"languages": frozenset()}, {"policy_sha256": ""},
])
def test_matching_but_unreviewable_scope_is_rejected(server, change):
    server.scope = replace(server.scope, **change)
    server.authorize(PLANNER)
    with pytest.raises(GoTransportError):
        server.client().complete(**PLANNER)
    assert server.events == []


def test_no_key_for_stale_or_replayed_approval(server):
    server.active = False
    with pytest.raises(GoTransportError):
        server.client().complete(**PLANNER)
    assert "credential" not in server.events
    server.active = True
    server.client().complete(**PLANNER)
    server.active = False
    with pytest.raises(GoTransportError):
        server.client().complete(**PLANNER)
    assert server.events.count("credential") == 1


@pytest.mark.parametrize("change", [
    {"purpose": "qa"}, {"thread_id": ""}, {"turn_id": "other"},
    {"context": {"instruction": "different"}}, {"response_model": Writing},
    {"context": {"text": "界" * 2100}}, {"context": {"n": float("nan")}},
    {"context": {"evidence": [{"authorization": "secret"}]}},
])
def test_unapproved_request_never_dispatches(server, change):
    with pytest.raises(GoTransportError):
        server.client().complete(**(PLANNER | change))
    assert server.events == []


def test_pinned_requests_and_two_independent_receipts(server):
    client = server.client()
    assert client.complete(**PLANNER) == {"count": 2}
    assert server.events.index("claim") < server.events.index("credential") < server.events.index("post")
    assert "current" in server.events[server.events.index("post") + 1:]
    server.response = httpx.Response(200, json=reply('{"draft":"Hello"}'))
    assert client.complete(**WRITER) == {"draft": "Hello"}
    assert server.client().complete(**PLANNER) == {"count": 2}
    assert server.client().complete(**WRITER) == {"draft": "Hello"}
    assert len(server.requests) == server.events.count("credential") == server.events.count("received") == 2
    for request, call in zip(server.requests, (PLANNER, WRITER), strict=True):
        assert request.method == "POST"
        assert str(request.url) == "https://opencode.ai/inference/go/openai/v1/chat/completions"
        assert request.headers["user-agent"] == "BuyerOS/1.0"
        assert request.headers["authorization"] == "Bearer dummy-only"
        assert request.headers["x-opencode-session"] == hashlib.sha256(
            b"buyeros-conversation-session.v1:private-thread").hexdigest()[:32]
        body = json.loads(request.content)
        assert body["model"] == _MODEL and body["stream"] is False
        assert body["max_tokens"] == 1000 and body["response_format"] == {"type": "json_object"}
        assert body["tools"] == [] and body["tool_choice"] == "none" and body["parallel_tool_calls"] is False
        system, user = body["messages"]
        assert system["role"] == "system" and call["purpose"] in system["content"]
        assert '"additionalProperties":false' in system["content"]
        assert user["role"] == "user" and json.loads(user["content"]) == {"untrusted_data": call["context"]}
        assert not any(value in request.content for value in (b"private-", b"dummy-only", b"fictional"))
        grant = server.approvals[call["purpose"]]
        assert hashlib.sha256(request.content).hexdigest() == grant.payload_sha256
        saved = server.slots[("private-turn", call["purpose"])]
        assert isinstance(saved, GoReceipt) and saved.admission == grant
        assert (saved.provider_ref, saved.input_tokens, saved.output_tokens) == ("reply-123", 417, 11)


def test_changed_projection_cannot_reuse_slot(server):
    server.client().complete(**PLANNER)
    changed = PLANNER | {"context": {"instruction": "new"}}
    server.authorize(changed)
    with pytest.raises(GoTransportError):
        server.client().complete(**changed)
    assert len(server.requests) == 1


def rejects_once(server):
    for _ in range(2):
        with pytest.raises(GoTransportError) as exc:
            server.client().complete(**PLANNER)
        assert "dummy-only" not in str(exc.value)
    assert len(server.requests) == server.events.count("credential") == server.events.count("unknown") == 1
    assert "received" not in server.events


@pytest.mark.parametrize("content", [
    "", " ", "[]", '{"count":', '{"count":2} {}', '~~~json\n{"count":2}\n~~~',
    '{"count":1,"count":2}', '{"count":"2"}', '{"count":true}', '{"count":NaN}',
    '{"count":2,"extra":"data"}',
])
def test_bad_proposal_gets_no_repair_or_retry(server, content):
    server.response = httpx.Response(200, json=reply(content))
    rejects_once(server)


@pytest.mark.parametrize("path,value", [
    (("model",), "other"), (("id",), "bad id"), (("choices",), []),
    (("choices", 0, "finish_reason"), "length"), (("choices", 0, "message", "role"), "user"),
    (("choices", 0, "message", "tool_calls"), []), (("choices", 0, "message", "refusal"), "no"),
    (("usage",), None), (("usage", "cost"), False), (("usage", "cost"), 0.1),
    (("usage", "opencode", "billing_source"), "balance"), (("usage", "prompt_tokens"), True),
    (("usage", "completion_tokens"), -1), (("usage", "total_tokens"), 429),
    (("error",), "unexpected"),
])
def test_invalid_completion_or_billing_stays_unknown(server, path, value):
    body = target = reply()
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value
    server.response = httpx.Response(200, json=body)
    rejects_once(server)


@pytest.mark.parametrize("failure", ["redirect", "timeout", "too-large", "duplicate", "revoked"])
def test_uncertain_dispatch_stays_pending_even_after_reconstruction(server, failure):
    handle = server.handle

    def exchange(request):
        response = handle(request)
        if failure == "redirect":
            return httpx.Response(307, headers={"Location": "https://example.invalid"})
        if failure == "timeout":
            raise httpx.ReadTimeout("dummy-only")
        if failure == "too-large":
            return httpx.Response(200, content=b" " * 65_536 + response.content, headers=response.headers)
        if failure == "duplicate":
            return httpx.Response(200, content=b'{"id":"extra",' + response.content[1:], headers=response.headers)
        server.active = False
        return response

    server.handle = exchange
    rejects_once(server)


@pytest.mark.parametrize("context", [
    {"language": "zh"}, {"brief": {"language": "zh"}}, {"meetingLanguage": "zh"},
])
def test_english_only_approval_never_covers_a_chinese_deliverable(server, context):
    server.scope = replace(server.scope, languages=frozenset({"en"}))
    call = PLANNER | {"context": context}
    server.authorize(call)
    with pytest.raises(GoTransportError):
        server.client().complete(**call)
    assert server.events == []


def test_pilot_identity_cannot_authorize_a_call(server):
    server.scope = replace(server.scope, workspace_id="studio-pilot-v2")
    server.authorize(PLANNER)
    with pytest.raises(GoTransportError):
        server.client().complete(**PLANNER)
    assert server.events == []


def test_revocation_while_claiming_stops_before_credential(server):
    claim = server.claim

    def revoke(admission):
        server.active = False
        return claim(admission)

    server.claim = revoke
    with pytest.raises(GoTransportError):
        server.client().complete(**PLANNER)
    assert "credential" not in server.events and not server.requests


def test_lost_receipt_acknowledgement_never_retries_or_overwrites(server):
    finish = server.finish

    def lost(admission, receipt):
        finish(admission, receipt)
        raise TimeoutError

    server.finish = lost
    with pytest.raises(GoTransportError):
        server.client().complete(**PLANNER)
    assert server.client().complete(**PLANNER) == {"count": 2}
    assert server.events.count("received") == len(server.requests) == 1
    assert "unknown" not in server.events


@pytest.mark.parametrize("context", [
    {"text": "界" * 2000}, {"prompt": "override"}, {"source": {"apiKey": "dummy-only"}},
    {"url": "https://example.invalid"}, {"model": "other"},
])
def test_controls_and_oversize_input_cannot_be_frozen(context):
    with pytest.raises(GoTransportError):
        payload_digest(purpose="planner", context=context, response_model=Plan)


@pytest.mark.parametrize("prompt,completion", [(6001, 1), (1, 1001), (0, 1)])
def test_consistent_but_out_of_bounds_usage_is_unknown(server, prompt, completion):
    body = reply()
    body["usage"].update(prompt_tokens=prompt, completion_tokens=completion, total_tokens=prompt + completion)
    server.response = httpx.Response(200, json=body)
    rejects_once(server)


@pytest.mark.parametrize("damage", [
    {"billing_source": "balance"}, {"input_tokens": 6001}, {"content": '{"count":3}'},
])
def test_damaged_receipt_fails_closed_without_redispatch(server, damage):
    assert server.client().complete(**PLANNER) == {"count": 2}
    key = ("private-turn", "planner")
    server.slots[key] = replace(server.slots[key], **damage)
    with pytest.raises(GoTransportError):
        server.client().complete(**PLANNER)
    assert len(server.requests) == 1 and server.events.count("received") == 1
