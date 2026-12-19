"""One fictional conversation through both real pilot contracts, offline."""
import hashlib
import json

import httpx
import pytest

from buyeros_api.studio_pilot.go_transport import GoTransport, _payload
from studio_pilot_chat_scenario import EDIT, NAMES, ORDER, PROMPTS, conversation
from test_studio_pilot_go import Server
from test_studio_pilot_go_contract import envelope


PLANS = (
    dict(actions=["document", "compare", "draft"], position=0, flags=[]),
    dict(actions=["draft", "meeting"], position=2, flags=["gentle"]),
    dict(actions=["meeting"], position=0, flags=["meeting_en", "pause", "remember_short"]),
)


class ScenarioServer(Server):
    def __init__(self, selections):
        super().__init__()
        self.selections = selections
        self.manifest = {}
        self.grants = {}
        self.client_instance = GoTransport(bindings=self, transport=httpx.MockTransport(self.handle))

    def complete(self, **kwargs):
        slot = (kwargs["turn_id"], kwargs["purpose"])
        if slot not in self.manifest:
            self.manifest[slot] = _payload(kwargs["purpose"], kwargs["context"], kwargs["response_model"])
            self.authorize(kwargs)
            self.grants[slot] = self.approvals[kwargs["purpose"]]
        self.approvals[kwargs["purpose"]] = self.grants[slot]
        return self.client_instance.complete(**kwargs)

    def handle(self, request):
        self.requests.append(request)
        body = json.loads(request.content)
        data = json.loads(body["messages"][1]["content"])["untrusted_data"]
        index = (len(self.requests) - 1) // 2
        if "instruction" in data:
            assert data["instruction"] == PROMPTS[index]
            response = PLANS[index]
        else:
            response = {"choices": self.selections[index]}
            assert data["citations"] == (["document"] if index == 0 else ["buyer"])
        assert body["tools"] == [] and body["tool_choice"] == "none"
        assert not any(label.encode() in request.content for label in (EDIT, "case-2", NAMES[0], NAMES[2]))
        return httpx.Response(200, json=envelope(json.dumps(response)) | {"id": f"mock-{len(self.requests)}"})


def verify_turns(turns):
    assert len(turns) == 3
    assert len({request.threadId for request, _, _, _ in turns}) == 1
    assert len({request.clientMessageId for request, _, _, _ in turns}) == 3
    a, b, c = [plan["assistant"] for _, _, plan, _ in turns]
    assert all(result["order"] == ORDER and result["sourceVersion"] == 1 for result in (a, b, c))
    assert a["emailState"] == "waiting" and not a["emails"] and not a.get("buyerId")
    assert a["document"]["supported"] and a["citations"] == ["document"]
    assert all(word in a["document"]["title"] for word in ("批發", "零售", "餐飲"))
    assert [(s["action"], s["status"], s["requires"]) for s in a["steps"]] == [
        ("document", "done", []), ("compare", "done", ["document"]), ("draft", "choice", ["compare"]),
    ]
    assert b["emailState"] == "ready" and b["gentle"] and b["meetingLanguage"] == "zh"
    assert len(b["emails"]) == 1 and b["emails"][0]["kind"] == "intro"
    email = b["emails"][0]
    assert email["buyerId"] == ORDER[1] and email["body"].startswith("Hello Example Bravo team,")
    assert all(name not in str(email) for name in (NAMES[0], NAMES[2]))
    for result in (b, c):
        assert result["buyerId"] == ORDER[1] and result["versions"][ORDER[1]] == 1
        assert set(result["citations"]) == {"buyer", "document"}
        assert result["document"] == a["document"]
        assert len(set(result["questions"])) == 3
    assert all(q.endswith("？") for q in b["questions"])
    assert c["meetingLanguage"] == "en" and all(q.isascii() and q.endswith("?") for q in c["questions"])
    assert c["emailState"] == "paused" and c["emailBuyerId"] == ORDER[1] and not c["emails"]
    assert c["rememberShort"] and not turns[2][2]["brief"].get("concise")
    assert turns[1][3]["working"] == turns[2][3]["working"]
    assert turns[2][3]["working"]["body"].endswith(EDIT)
    assert EDIT not in str(turns[2][2])


@pytest.mark.parametrize("pick", [1, 2])
def test_one_thread_and_idempotent_replay(pick):
    backend = ScenarioServer([[1], [pick] * 6, [pick] * 3])
    turns = list(conversation(backend))
    verify_turns(turns)
    assert all(t[2]["assistant"]["mode"] == "simulation" for t in turns)
    assert len(backend.requests) == len(backend.manifest) == 6
    assert len({req.headers["x-opencode-session"] for req in backend.requests}) == 1
    assert [req.content for req in backend.requests] == list(backend.manifest.values())
    assert list(conversation(backend)) == turns
    assert len(backend.requests) == 6


def test_recorded_chat_choices_and_all_six_approved_projections():
    """13 December 2026, corrected v6.1. The fixtures contain no provider IDs."""
    backend = ScenarioServer([[1], [1, 2, 2, 2, 1, 2], [2, 1, 2]])
    turns = list(conversation(backend))
    verify_turns(turns)
    assert len(backend.requests) == 6
    assert all(t[2]["assistant"]["mode"] == "simulation" for t in turns)
    assert [s["action"] for s in turns[-1][2]["steps"]] == ["meeting", "draft"]
    assert turns[-1][2]["steps"][-1]["status"] == "paused"
    plans = json.dumps([t[2] for t in turns], ensure_ascii=False, sort_keys=True)
    assert hashlib.sha256(plans.encode()).hexdigest() == (
        "257bfece73bc0e6487605ed6373559281cacf83288c17ff8d00f9733317e3efb"
    )
