"""Selected brand documents answer locally in the same Studio turn."""
from copy import deepcopy
import json
import re

from buyeros_api.studio_pilot.assistant import AssistantRequest, run_turn
from buyeros_api.studio_pilot.domain import _visible
from buyeros_api.studio_pilot.documents import extract_file


BRIEF = {
    "product": "Sales operations advisory", "market": "Singapore", "count": 1,
    "email": False, "language": "en", "revision": 1, "concise": False,
}
BRAND = {
    "id": "northstar", "name": "Northstar Advisory", "project": "Singapore · Advisory",
    "market": "Singapore", "product": "Sales operations advisory", "positioning": "",
    "tone": "Direct and practical", "criteria": "B2B sales leaders", "exclusions": "",
}
MARKDOWN = (
    b"# Scope\n\nDiscovery workshop covers the current sales process and pipeline review.\n\n"
    b"# Deliverables\n\nDeliverables include a forecast model and weekly operating cadence.\n\n"
    b"# Budget\n\nFees depend on scope, teams and timeline.\n"
)
QUESTION = "What deliverables are included in the brief?"


def document():
    return extract_file("northstar-advisory.md", MARKDOWN)


def project_for(selected, *, legacy=None):
    return {
        "brand": deepcopy(BRAND), "buyers": [], "sourceDocuments": selected,
        "documentSelection": True, "hasBrandDocuments": True,
        **({"source": legacy} if legacy else {}),
    }


def request_for(text=QUESTION, *, source=False, message="turn-1", command=None):
    return AssistantRequest(
        brandId="northstar", threadId="thread-northstar", clientMessageId=message, revision=1,
        text=text, lang="en", brief=BRIEF, source=source, selected=[], mode="simulation",
        command=command,
    )


def test_selected_northstar_brief_answers_with_exact_passage_citation():
    brief = document()
    thread = {"id": "thread-northstar", "brief": BRIEF, "sourceIds": [brief["id"]], "source": False}
    before = deepcopy(thread)
    plan = run_turn(request_for(), project_for([brief]), thread, True)
    assistant = plan["assistant"]
    assert thread == before
    assert assistant["view"] == "document" and assistant["mode"] == "simulation"
    assert assistant["steps"] == [{
        "id": "document", "action": "document", "skill": "understand-documents",
        "status": "done", "requires": [],
    }]
    assert assistant["citations"] == ["document"]
    answer = assistant["document"]
    assert answer["supported"] is True
    assert "forecast model" in answer["title"] and "weekly operating cadence" in answer["title"]
    citation = answer["citation"]
    assert citation["docId"] == brief["id"]
    assert citation["docName"] == "northstar-advisory.md"
    assert citation["sourceType"] == "md"
    assert citation["docVersion"] == 1
    assert citation["chunkId"] == "c2"
    assert citation["heading"] == "Deliverables"
    assert citation["excerpt"] == "Deliverables include a forecast model and weekly operating cadence."
    assert "Discovery workshop" in citation["contextBefore"] and "Fees depend" in citation["contextAfter"]
    assert answer["citations"] == [citation]
    assert assistant.get("sourceVersion") is None
    serialized = json.dumps(plan, ensure_ascii=False).lower()
    assert not re.search(r"\b(?:golden resources|rice|packaging)\b", serialized)


def test_missing_or_removed_selection_never_falls_back_to_tc01_or_other_documents():
    legacy = {"name": "TC-01 sample", "date": "2026-12-01", "version": 1,
              "excerpt": "Thai rice for a proposed Great Britain wholesale, retail and foodservice pilot."}
    thread = {"id": "thread-northstar", "brief": BRIEF, "sourceIds": ["removed-document"], "source": False}
    plan = run_turn(request_for(), project_for([], legacy=legacy), thread, True)
    assistant = plan["assistant"]
    assert assistant["view"] == "document"
    assert assistant["steps"][0]["status"] == "choice"
    assert assistant["steps"][0]["reason"] == "select_source"
    assert "document" not in assistant and assistant["citations"] == []
    serialized = json.dumps(plan, ensure_ascii=False).lower()
    assert "forecast model" not in serialized and "thai rice" not in serialized


def test_deselected_brand_documents_wait_for_an_explicit_selection():
    brief = document()
    project = {
        "brand": deepcopy(BRAND), "buyers": [], "sourceDocuments": [],
        "documentSelection": False, "hasBrandDocuments": True,
    }
    thread = {"id": "thread-northstar", "brief": BRIEF, "sourceIds": [], "source": False}
    plan = run_turn(request_for(), project, thread, True)
    assistant = plan["assistant"]
    assert assistant["view"] == "document"
    assert assistant["steps"][0]["status"] == "choice"
    assert assistant["steps"][0]["reason"] == "select_source"
    assert "document" not in assistant and assistant["citations"] == []
    assert brief["id"] not in json.dumps(plan)


def test_pending_question_resumes_with_selected_files_without_duplicate_turn():
    brief = document()
    waiting = run_turn(
        request_for(), {**project_for([]), "documentSelection": True},
        {"id": "thread-northstar", "brief": BRIEF, "sourceIds": [], "source": False}, True,
    )
    thread = {
        "id": "thread-northstar", "brief": waiting["brief"], "sourceIds": [brief["id"]],
        "source": False, "stage": "document", "awaitingSource": True, "plan": waiting,
        "log": [{"by": "user", "text": QUESTION}],
    }
    resumed = run_turn(
        request_for(command={"kind": "source"}, message="turn-source"),
        project_for([brief]), thread, True,
    )
    assistant = resumed["assistant"]
    assert assistant["view"] == "document"
    assert assistant["document"]["supported"] is True
    assert assistant["document"]["citation"]["chunkId"] == "c2"
    assert assistant["steps"][0]["status"] == "done"
    assert assistant.get("sourceVersion") is None


def test_legacy_tc01_document_answer_keeps_its_original_contract():
    legacy = {"name": "TC-01 sample", "date": "2026-12-01", "version": 1,
              "excerpt": "Thai rice for a proposed Great Britain wholesale, retail and foodservice pilot."}
    project = {
        "brand": deepcopy(BRAND), "buyers": [], "source": legacy,
        "sourceDocuments": [], "documentSelection": False, "hasBrandDocuments": False,
    }
    thread = {"id": "thread-northstar", "brief": BRIEF, "sourceIds": [], "source": True}
    plan = run_turn(
        request_for("Which channels are in the proposed pilot according to TC-01?", source=True),
        project, thread, True,
    )
    assistant = plan["assistant"]
    assert assistant["view"] == "document" and assistant["sourceVersion"] == 1
    assert assistant["citations"] == ["document"]
    assert assistant["document"]["supported"] is True
    assert "citation" not in assistant["document"]


class SpyBackend:
    def __init__(self):
        self.calls = []

    def complete(self, *, purpose, thread_id, turn_id, context, response_model):
        self.calls.append((purpose, json.dumps(context, ensure_ascii=False)))
        if purpose == "planner":
            return {"steps": [{"action": "document"}]}
        raise AssertionError("Uploaded document text reached the reply writer")


def test_uploaded_brief_text_stays_outside_provider_requests():
    brief = document()
    thread = {"id": "thread-northstar", "brief": BRIEF, "sourceIds": [brief["id"]], "source": False}
    backend = SpyBackend()
    plan = run_turn(request_for(), project_for([brief]), thread, True, backend=backend)
    assert plan["assistant"]["document"]["supported"] is True
    assert [purpose for purpose, _ in backend.calls] == ["planner"]
    payload = "\n".join(context for _, context in backend.calls).lower()
    assert "forecast model" not in payload and "weekly operating cadence" not in payload
    assert brief["chunks"][1]["text"].lower() not in payload


def test_changed_document_version_marks_the_plan_stale_until_reasked():
    brief = document()
    thread = {"id": "thread-northstar", "brief": BRIEF, "sourceIds": [brief["id"]], "source": False}
    plan = run_turn(request_for(), project_for([brief]), thread, True)
    stored = {
        **thread, "title": "Northstar reply", "compose": "", "stage": "document", "previous": [],
        "selected": [], "plan": plan, "log": [{"by": "user", "text": QUESTION}],
    }
    room = {
        "brand": deepcopy(BRAND), "enabled": True, "memories": [], "threads": [stored], "drafts": [],
        "saved": [], "manual": [], "documents": [{**brief, "version": 2}],
        "opportunities": [], "followups": [], "buyerContacts": [], "mailboxItems": [], "buyerNotes": [],
    }
    visible = _visible(room, {"brand": BRAND, "buyers": [], "source": None})
    assert visible["threads"][0]["stage"] == "blocked"
    assert visible["threads"][0]["blockedBy"] == "stale"
    assert "plan" not in visible["threads"][0]
