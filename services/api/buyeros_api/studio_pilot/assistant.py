"""Smart automatic Studio. Live turns require a separately admitted backend."""
from __future__ import annotations

import re
from typing import Literal

from pydantic import Field, model_validator

from ..sales.registry import load_skill
from ..sales.turn_contracts import MAX_TURN_STEPS
from .intent import (IntentProposal, active_length_edit, held_mail_action, interpret, pending_choices, propose,
                     source_requirements, translating_followup, waiting_for_source)
from .go_transport import GoTransport
from .planning import PlanRequest, _market_key, _mentions, _normal, _SKILLS, _WRITING, document_source_ready
from .schema import Channel, Key, Plan, ReplyApproval, Strict
from .replies import reply_plan
from .execution import prepare_results
from .relationship import relationship_plan
from .opportunities import opportunity_plan



class Command(Strict):
    kind: Literal["source","channel","draft","objection","followup","meeting","pause","resume","cancel","batch"]
    buyerId: Key | None=None
    ids: list[Key]=Field(default_factory=list,max_length=12)
    channel: Channel | None=None

    @model_validator(mode="after")
    def check_fields(self):
        if (self.kind in _WRITING|{"meeting"}) != bool(self.buyerId):
            raise ValueError("Choose a company for this action")
        if (self.kind=="batch") != bool(self.ids) or (self.kind!="channel" and self.channel):
            raise ValueError("Unexpected controls")
        return self


class AssistantRequest(PlanRequest):
    replyApproval: ReplyApproval | None = None
    mode: Literal["rules","simulation","live"]="simulation"
    temporary: bool=False
    command: Command | None=None
    translateEditsFor: Key | None = None

    @model_validator(mode="after")
    def no_injected_plan(self):
        if self.proposal is not None:
            raise ValueError("Plans are server generated")
        return self


def _command_plan(req, project, thread, old):
    """Explicit choices never need an interpretation call."""
    cmd=req.command
    brief=req.brief.model_dump(exclude_none=True)
    controls=dict(gentle=old.get("gentle",False),meetingLanguage=old.get("meetingLanguage",req.lang),
                  batch=False,rememberShort=False,resume=False,pause=False,cancel=False)
    buyer=cmd.buyerId
    pending=pending_choices(old)
    if cmd.kind=="channel":
        if cmd.channel!=brief.get("channel"):
            brief["revision"]+=1
        brief.pop("channel",None)
        if cmd.channel:
            brief["channel"]=cmd.channel
        actions=["compare"]+(pending or (["draft"] if brief["email"] else []))
        controls["batch"]=bool(old.get("batch"))
    elif cmd.kind=="source":
        if not thread.get("awaitingSource") or not document_source_ready(req, project):
            raise ValueError("No source selection in progress")
        # Confirming evidence unlocks only steps that were waiting for evidence.
        # In particular it cannot resume paused mail or repeat completed work.
        actions=[s["action"] for s in old.get("steps",[])
                 if s["status"]=="choice" and s.get("reason")=="select_source"
                 and (s["action"] not in _WRITING or old.get("emailState") not in {"paused","cancelled"})]
        if "document" not in actions:
            actions=["document"]
        buyer=old.get("buyerId")
        controls["batch"]=bool(old.get("batch"))
    elif cmd.kind=="batch":
        if not old.get("batch") or old.get("order")!=cmd.ids or req.selected!=cmd.ids or old.get("emails"):
            raise ValueError("Reconfirm current companies")
        controls["batch"]=True
        actions=["draft"]
    elif cmd.kind in {"resume","pause","cancel"}:
        if cmd.kind=="resume" and old.get("emailState")!="paused":
            raise ValueError("No paused email")
        if cmd.kind!="resume" and old.get("emailState") not in {"waiting","ready","paused"}:
            raise ValueError("No active email")
        controls[cmd.kind]=True
        buyer=old.get("emailBuyerId") or thread.get("working",{}).get("buyerId")
        actions=[held_mail_action(thread) or "draft"]
    else:
        actions=[cmd.kind]
        # Choosing an addressee also unlocks independently requested meeting work.
        if cmd.kind in pending:
            actions=pending
    if not req.source and cmd.kind not in {"cancel", "pause"}:
        required = source_requirements(old, set(actions))
        actions = [a for a in ("document", "compare") if a in required and a not in actions] + actions
    if any(a in _WRITING for a in actions):
        brief["email"]=not (controls["cancel"] or controls["pause"])
    return {"id":req.clientMessageId,"brief":brief,"buyerId":buyer,"controls":controls,
            "steps":[{"id":a,"action":a,"skill":_SKILLS[a][0],"status":"ready","requires":[]} for a in actions]}


def _context(request,thread):
    """Bind the full local context. The Go adapter projects only approved fields."""
    old=thread.get("plan",{}).get("assistant",{})
    context=dict(instruction=request.text,language=request.lang,brief=request.brief.model_dump(exclude_none=True),
                choices=list(range(1,len(request.selected)+1)),sourceSelected=request.source,
                activePosition=(request.selected.index(request.activeId)+1 if request.activeId in request.selected else None),
                pending=pending_choices(old),waitingForSource=waiting_for_source(old),heldMail=held_mail_action(thread),
                emailState=old.get("emailState","none"),meetingLanguage=old.get("meetingLanguage",request.lang))
    if translating_followup(request,thread):
        context["translateFollowup"]=True
    elif edit:=active_length_edit(request,thread):
        context["lengthEdit"]=edit
    return context


def _resolve(request, project, thread, can_write, mode, backend):
    old=thread.get("plan",{}).get("assistant",{})
    if request.command:
        return _command_plan(request,project,thread,old),mode
    if mode in {"simulation", "live"}:
        try:
            if backend is None:
                raw=propose(request,project,thread)
            else:
                raw=backend.complete(purpose="planner",thread_id=request.threadId,turn_id=request.clientMessageId,
                                     context=_context(request,thread),response_model=IntentProposal)
            candidate=IntentProposal.model_validate(raw).model_dump(exclude_none=True)
            return interpret(request,project,thread,can_write,proposal=candidate),mode
        except (ValueError,RuntimeError,TimeoutError):
            mode="fallback"
    return interpret(request,project,thread,can_write),mode


def _order(request,project,brief,compare,named):
    records=project["buyers"]
    market=_market_key(brief["market"])
    same=market==_market_key(project["brand"]["market"])
    rows=[row for row in records if not row.get("unclassified") and row.get("signal") and row.get("date") and
          (same if row.get("version") else _market_key(row["region"]["en"])==market)]
    options=[row["id"] for row in rows if not brief.get("channel") or row["channel"]==brief["channel"]]
    if not compare:
        return [key for key in request.selected if key in options],False
    if named:
        return [key for key in options if key in named][:brief["count"]],False
    if not brief.get("channel") and not request.selected and not request.command:
        return [],bool(options)
    if not brief.get("channel") and not request.selected and request.command and request.command.kind=="source":
        return [],bool(options)
    same_scope=(request.brief.channel==brief.get("channel") and request.brief.market==brief["market"] and
                request.brief.product==brief["product"])
    keep=[key for key in request.selected if same_scope and key in options]
    return list(dict.fromkeys(keep+options))[:brief["count"]],False


def run_turn(request:AssistantRequest,project:dict,thread:dict,can_write:bool,*,backend:GoTransport|None=None)->dict:
    """Plan once on the current scope. Temporary chats never use a backend."""
    if request.mode == "live" and (backend is None or request.temporary):
        raise ValueError("Live mode unavailable")
    if request.brandId!=project["brand"]["id"] or thread and thread.get("id")!=request.threadId:
        raise ValueError("Foreign scope")
    records={b["id"]:b for b in project["buyers"]}
    if set(request.selected)-records.keys() or (request.activeId and request.activeId not in records):
        raise ValueError("Unknown choice")
    mode="rules" if request.temporary else request.mode
    if mode=="rules":
        backend=None
    reply = reply_plan(request, project, thread, can_write, backend)
    if reply is not None:
        return reply
    if can_write and not request.temporary and not request.command:
        deal=opportunity_plan(request, project, thread, backend)
        if deal is not None:
            return deal
        review=relationship_plan(request, project, thread, backend)
        if review is not None:
            return review
    # Keep legacy explicit quotations out of the planner. Current clients
    # identify the open revision instead of copying its text into the prompt.
    quoted_line = None
    quote = re.search(r'\n(?:Also translate this line:\s*"([^"\r\n]+)"|一併翻譯[：:]\s*「([^」\r\n]+)」)\s*\Z',
                      request.text, re.I)
    if quote:
        instruction = request.text[:quote.start()].strip()
        if not instruction or request.command:
            raise ValueError("missing translation instruction")
        request = request.model_copy(update={"text": instruction})
        if mode == "live" and can_write and translating_followup(request, thread):
            quoted_line = quote[1] or quote[2]
    proposed,mode=_resolve(request,project,thread,can_write,mode,backend)
    controls=proposed["controls"]
    brief=proposed["brief"]
    old=thread.get("plan",{}).get("assistant",{})
    target=proposed.get("buyerId")
    if target and target not in records:
        raise ValueError("Unknown recipient")
    if controls.get("resume") and old.get("emailState")=="cancelled":
        controls.update(resume=False,clarification="request")
        proposed["steps"]=[]
    actions=[step["action"] for step in proposed["steps"]]
    if len(actions)!=len(set(actions)) or len(actions)>len(_SKILLS):
        raise ValueError("Invalid step set")
    if controls.get("pause") or controls.get("cancel"):
        if "meeting" not in actions and controls.get("clarification")!="buyer":
            target=old.get("emailBuyerId") or thread.get("working",{}).get("buyerId")
        if not _WRITING.intersection(actions):
            actions.append(held_mail_action(thread) or "draft")
    if controls.get("resume"):
        target=old.get("emailBuyerId") or thread.get("working",{}).get("buyerId")
        if target not in records:
            target=None
        if not _WRITING.intersection(actions):
            actions.append(held_mail_action(thread) or "draft")
    if not actions:
        actions=["clarify"]
    for action in actions:
        skill_id,capability=_SKILLS[action]
        skill=load_skill(skill_id,"1")
        if ("zh-HK" if request.lang=="zh" else "en") not in skill.languages or capability not in skill.allowed_actions:
            raise ValueError("Unavailable skill")
    _,named=_mentions(_normal(request.text),records)
    if request.command:
        named=set()
    order,choose_channel=_order(request,project,brief,"compare" in actions,named)
    if target and not order:
        order=[target]
    if "compare" in actions and len(named)>1 and not target:
        order=[b["id"] for b in project["buyers"] if b["id"] in named and b["id"] in order]
    if controls.get("batch"):
        target=None
    waiting_file="document" in actions and not document_source_ready(request,project)
    if waiting_file:
        order=[]
    # A controls edit is never a new authorisation to use the old target.
    state=dict(mode=mode,order=order,steps=[],groups=[],emailState="none",questions=[],emails=[],
               meetingLanguage=controls.get("meetingLanguage",request.lang),gentle=controls.get("gentle",False),
               rememberShort=controls.get("rememberShort",False),batch=controls.get("batch",False),
               resume=controls.get("resume",False),citations=[],versions={},remaining=[],invalidated=[])
    if controls.get("clarification"):
        state["clarification"]=controls["clarification"]
    if target:
        state["buyerId"]=target
    held=old.get("emailBuyerId") or thread.get("working",{}).get("buyerId")
    if (controls.get("pause") or old.get("emailState")=="paused") and held in records:
        state["emailBuyerId"]=held
    if target and _WRITING.intersection(actions) and not (controls.get("pause") or controls.get("cancel")):
        state["emailBuyerId"]=target
    if request.source and project.get("source") and not project.get("documentSelection"):
        state["sourceVersion"]=project["source"].get("version",1)
    for key in set(order)|({target} if target else set()):
        state["versions"][key]=records[key].get("version",1)
    window=[]
    for action in actions:
        if len(window)==MAX_TURN_STEPS or (action in _WRITING and len(_WRITING.intersection(window))==2):
            state["groups"].append(window)
            window=[]
        window.append(action)
    if window:
        state["groups"].append(window)
    result=prepare_results(request,project,thread,brief,state,proposed,records,can_write,backend,choose_channel,
                           quoted_line=quoted_line)
    # The conversation can contain multiple bounded windows. Never return an
    # oversized turn to a client that only understands the v1 contract.
    steps=result["steps"]
    body={"id":request.clientMessageId,"brief":brief,"steps":steps[:len(state["groups"][0])],
          "decision":result["view"],"assistant":result}
    if target:
        body["buyerId"]=target
    return Plan.model_validate(body).model_dump(exclude_none=True)
