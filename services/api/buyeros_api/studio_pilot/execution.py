"""Deterministic execution windows and evidence checks for the private Studio."""
import re

from . import writing
from .documents import answer_from_documents, contextual_query
from .intent import translating_followup
from .planning import _CHAINS, _SKILLS, _MAIL_KINDS as KINDS, _WRITING as WRITING


def _produce(inputs, state, request, backend):
    """One model-shaped reply for all compatible outputs. Invalid data never becomes a tool call."""
    if state["mode"] in {"simulation", "live"}:
        try:
            raw=(writing.simulate_writer(**inputs) if backend is None else
                 backend.complete(purpose="writer",thread_id=request.threadId,turn_id=request.clientMessageId,
                                  context=writing.writing_context(**inputs),response_model=writing.WriterReply))
            return writing.write_results(**inputs,proposal=raw)
        except (ValueError,RuntimeError,TimeoutError):
            state["mode"]="fallback"
    return writing.write_results(**inputs)


def _eligible(buyer):
    return bool(buyer and buyer.get("eligibility")=="accepted" and not buyer.get("unclassified")
                and buyer.get("version") and buyer.get("date") and buyer.get("signal"))


def _record_outputs(results, target, state):
    state["citations"]=list(dict.fromkeys(state["citations"]+results["citations"]))
    if "document" in results:
        state["document"]=results["document"]
    if target:
        state["emails"].extend({**e,"buyerId":target} for e in results.get("emails",[]))
        if "questions" in results:
            state["questions"]=results["questions"]


def _agenda_translation(thread, old, inputs):
    buyer = inputs["buyer"]
    text = inputs["question"]
    if (thread.get("stage") != "meeting" or not buyer or buyer["id"] != old.get("buyerId")
            or old.get("versions", {}).get(buyer["id"]) != buyer.get("version", 1)
            or not re.search(r"改用|改做|轉做|翻譯|轉用|譯做|\b(?:translate|switch|change)\b", text, re.I)):
        return None
    source = "en" if inputs["meeting_language"] == "zh" else "zh"
    candidates = []
    if old.get("meetingLanguage") == source:
        candidates.append(old.get("questions", []))
    if re.search(r"原本|原來|\b(?:original|previous)\b", text, re.I):
        # The preceding answer may already have been translated. Only match
        # complete same-buyer agendas. No transcript text enters the writer.
        for line in reversed(thread.get("log", [])):
            if line.get("by") == "assistant" and line.get("buyerId") == buyer["id"]:
                candidates.append(line["text"].splitlines()[1:])
    for questions in candidates:
        match = writing.question_indices(buyer, inputs["brand"], inputs["brief"], source, questions)
        if match is not None:
            return match
    return None


def _followup_agenda(old, inputs):
    """Only reuse a complete agenda verified against this buyer and product."""
    buyer = inputs["buyer"]
    if (not buyer or not old.get("questions") or old.get("buyerId") != buyer["id"]
            or old.get("versions", {}).get(buyer["id"]) != buyer.get("version")
            or old.get("meetingLanguage") not in {"en", "zh"}):
        return None
    return writing.question_indices(buyer, inputs["brand"], inputs["brief"],
                                    old["meetingLanguage"], old["questions"])


def prepare_results(request,project,thread,brief,state,proposed,records,can_write,backend,choose_channel,
                    *, quoted_line=None):
    old=thread.get("plan",{}).get("assistant",{})
    control=proposed["controls"]
    target=state.get("buyerId")
    buyer=records.get(target)
    command=request.command
    batch=bool(command and command.kind=="batch")
    requested=[a for group in state["groups"] for a in group]
    has_email=any(a in WRITING for a in requested)
    brand_mode=bool(project.get("documentSelection"))
    brand_documents=project.get("sourceDocuments",[]) if brand_mode else []
    document_ready=(bool(brand_documents) if brand_mode else
                    bool(request.source and project.get("source")))
    language_missing=bool(project.get("knowledgeLanguageMissing") and brand_mode and not brand_documents)
    document_options=bool(project.get("hasBrandDocuments") or project.get("source"))
    awaiting="document" in requested and not document_ready and not language_missing
    working=thread.get("working",{})
    editing=bool(working and thread.get("stage")=="draft" and
                 request.brief.product!=brief["product"] and not target and not command)
    if thread.get("brief"):
        before=thread["brief"]
        if any(before.get(k)!=brief.get(k) for k in ("market","channel","product")):
            state["invalidated"]=[s["id"] for s in old.get("steps",[]) if s["action"]!="document"]
        elif target and target!=old.get("buyerId"):
            state["invalidated"]=[s["id"] for s in old.get("steps",[]) if s["id"] in WRITING]

    if control.get("cancel"):
        state["emailState"]="cancelled"
    elif control.get("pause") or (not has_email and old.get("emailState")=="paused"):
        state["emailState"]="paused"
    elif not has_email and old.get("emailState")=="cancelled":
        state["emailState"]="cancelled"
    elif has_email:
        state["emailState"]="waiting"
    if state["emailState"] in {"paused","cancelled"}:
        brief["email"]=False
    if old.get("emailState")=="cancelled" and state.get("resume"):
        state.update(resume=False,emailState="cancelled",clarification="request")

    def finish(action,status,reason=None,requires=()):
        step={"id":action,"action":action,"skill":_SKILLS[action][0],"status":status,"requires":list(requires)}
        if reason:
            step["reason"]=reason
        state["steps"].append(step)
        return step

    work=[]
    queue={}
    for window in state["groups"]:
        for action in window:
            if action=="research":
                finish(action,"blocked","research_disabled")
            elif action=="document" and language_missing:
                state["blockedBy"]="language"
                finish(action,"blocked","language_unavailable")
            elif action=="document" and awaiting:
                finish(action,"choice" if document_options else "blocked",
                       "select_source" if document_options else "source_unavailable")
            elif action=="report":
                finish(action,"ready","local_report")
            elif action=="clarify":
                finish(action,"choice",state.get("clarification","request"))
            elif action in WRITING and state["emailState"] in {"paused","cancelled"}:
                finish(action,state["emailState"])
            elif awaiting:
                finish(action,"choice","select_source",["document"] if "document" in queue else [])
            elif action=="compare":
                dependencies=["document"] if "document" in queue else []
                if _CHAINS.search(request.text) and not command:
                    state["order"]=[]
                    finish(action,"choice","no_confirmed_chains",dependencies)
                elif choose_channel:
                    finish(action,"choice","select_channel",dependencies)
                elif not state["order"]:
                    finish(action,"blocked","no_market_records",dependencies)
                else:
                    finish(action,"done",requires=dependencies)
            elif action in WRITING and not can_write:
                state["blockedBy"]="access"
                finish(action,"blocked","write_access_required")
            elif action in WRITING and (editing or state["resume"] and working and working.get("buyerId")==target):
                state["emailState"]="ready"
                finish(action,"ready","review_existing")
            elif action in WRITING and state["batch"]:
                finish(action,"choice","confirm_buyers",["compare"] if "compare" in queue else [])
            elif action in WRITING|{"meeting"} and not buyer:
                finish(action,"choice","select_buyer",["compare"] if "compare" in queue else [])
            elif action in WRITING and not _eligible(buyer):
                state["blockedBy"]="eligibility"
                finish(action,"blocked","buyer_review_required")
            else:
                work.append(action)
                finish(action,"ready")
            queue[action]=state["steps"][-1]

    # Selected brand documents are answered locally from their own passages.
    # Their text never enters a provider prompt. Legacy TC-01 stays unchanged.
    model_work=[action for action in work if not (brand_mode and action=="document")]
    inputs=dict(actions=model_work,buyer=buyer if any(a in WRITING|{"meeting"} for a in work) else None,
                source=project.get("source") if "document" in model_work else None,brand=project["brand"],brief=brief,
                language=request.lang,meeting_language=state["meetingLanguage"],
                gentle=state["gentle"],question=request.text)
    if work:
        if brand_mode and "document" in work:
            previous=[line.get("text","") for line in thread.get("log",[]) if line.get("by")=="user"][-3:]
            query=contextual_query(request.text, previous)
            state["document"]=answer_from_documents(brand_documents, query, language=request.lang,
                                                     glossary=(project.get("brand") or {}).get("glossary"))
            if state["document"].get("supported") and "document" not in state["citations"]:
                state["citations"].append("document")
        if model_work:
            try:
                if work == ["meeting"] and not command:
                    inputs["translation"] = _agenda_translation(thread, old, inputs)
                if "followup" in work and "meeting" not in requested:
                    inputs["agenda"] = _followup_agenda(old, inputs)
                    if (work == ["followup"] and not command and target == thread.get("activeId")
                            and translating_followup(request, thread)):
                        include_edits = state["mode"] == "live" and (
                            can_write and not request.temporary and request.translateEditsFor == working.get("id")
                            and working.get("version", 0) == 0 and not working.get("threadId"))
                        inputs["followup"] = writing.followup_translation(
                            inputs, working, (thread.get("pending") or {}).values(), quoted_line=quoted_line,
                            include_edits=include_edits)
                results=_produce(inputs,state,request,backend)
                if inputs.get("followup") and results.get("emails"):
                    # Bind review to the working revision only after the writer has been validated.
                    results["emails"][0]["translationOf"] = working["id"]
                _record_outputs(results,target,state)
            except ValueError:
                # Local, independent results can still be prepared when the other
                # requested operation has an unavailable fact or invalid source.
                for action in model_work:
                    try:
                        results=writing.write_results(**{**inputs,"actions":[action]})
                        _record_outputs(results,target,state)
                    except ValueError:
                        queue[action].update(status="blocked",reason="evidence_required")
        for action in work:
            if action=="document":
                if state.get("document",{}).get("supported"):
                    queue[action]["status"]="done"
                else:
                    queue[action].update(status="blocked",reason="unsupported_claim")
            elif action=="meeting" and state["questions"]:
                queue[action]["status"]="done"
            elif action in WRITING and any(e["kind"]==KINDS[action] for e in state["emails"]):
                queue[action]["status"]="done"
                state["emailState"]="ready"
    if batch:
        # The explicit list is the consent boundary. Do not fan out provider calls.
        state["mode"]="rules"
        for key in command.ids:
            if not can_write or not _eligible(records[key]):
                state["remaining"].append(key)
                continue
            try:
                private=writing.write_results(**{**inputs,"actions":["draft"],"buyer":records[key]})
                _record_outputs(private,key,state)
            except ValueError:
                state["remaining"].append(key)
        if state["emails"]:
            state["emailState"]="ready"
        queue["draft"].update(status="blocked" if state["remaining"] else "done")
        queue["draft"].pop("reason",None)
        if state["remaining"]:
            queue["draft"]["reason"]="buyer_review_required"

    if brand_mode:
        citation=(old.get("document") or {}).get("citation")
        if "document" not in requested and old.get("document",{}).get("supported") and citation:
            by_id={document["id"]:document for document in brand_documents}
            document=by_id.get(citation.get("docId"))
            chunk=next((item for item in (document or {}).get("chunks",[])
                        if item.get("id")==citation.get("chunkId")),None)
            version=int((document or {}).get("version") or 1)
            if (chunk and chunk.get("text")==citation.get("excerpt")
                    and version==int(citation.get("docVersion") or 1)):
                state["document"]=old["document"]
                if "document" not in state["citations"]:
                    state["citations"].append("document")
    elif ("document" not in requested and request.source and old.get("document")
            and old.get("sourceVersion")==state.get("sourceVersion")):
        state["document"]=old["document"]
        if old["document"].get("supported") and "document" not in state["citations"]:
            state["citations"].append("document")
    # Keep a completed, independent agenda across an email-only correction.
    if ("meeting" not in requested and target and target==old.get("buyerId") and old.get("questions")
            and old["versions"].get(target)==buyer.get("version",1)
            and old["meetingLanguage"]==state["meetingLanguage"]):
        state["questions"]=old["questions"]
        if "buyer" not in state["citations"]:
            state["citations"].append("buyer")

    if (not state["emails"] and re.search(r"寄出|發送|傳送|幫我寄|\b(?:send|export|publish)\b",request.text,re.I)
            and not command and "clarify" in requested):
        view="blocked"
    elif awaiting:
        view="document"
    elif (inputs.get("followup") and inputs["followup"].edits and not state["emails"]
          and state["mode"] == "fallback" and queue["followup"]["status"] == "blocked"):
        # The suggestion failed. Keep the original draft and its language available
        # for an explicit retry without treating the blocked step as completed.
        state["emailState"] = "ready"
        brief["language"] = working["brief"]["language"]
        view="draft"
    elif editing or state["resume"] and working and target==working["buyerId"] and can_write and _eligible(buyer):
        view="draft"
    elif state["emails"]:
        view="draft"
    elif state["questions"]:
        view="meeting"
    elif state.get("blockedBy") and "compare" not in queue:
        view="blocked"
    elif queue.get("compare",{}).get("reason")=="no_confirmed_chains":
        view="gap"
    elif "compare" in queue and not (state.get("clarification")=="buyer" and
                    (len(requested)==1 or old.get("order") and request.selected!=old["order"])):
        view="choose" if choose_channel else "shortlist" if state["order"] else "unavailable"
    elif state.get("clarification")=="buyer":
        view="recipient"
    elif state["emailState"] in {"paused","cancelled"}:
        view="clarify"
    elif has_email or "meeting" in queue:
        view="recipient" if not target else "blocked"
        if target:
            state["blockedBy"]="writing"
    elif "document" in queue:
        view="document"
    elif "report" in queue:
        view="report"
    elif "research" in queue:
        view="choose" if project.get("buyers") else "unavailable"
    elif re.search(r"(?:last (?:week|time)|saved|上次|上星期|上週|已儲存).*(?:buyers?|list|companies|名單|買家)",request.text,re.I):
        view="list"
    elif re.search(r"品牌資料|品牌介紹|brand (?:profile|details)",request.text,re.I):
        view="profile"
    elif working and thread.get("stage")=="draft" and state["rememberShort"]:
        view="draft"
    else:
        view="clarify"
    state["view"]=view
    return state
