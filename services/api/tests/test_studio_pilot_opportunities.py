"""Opportunity scoping, append-only storage and bounded recommendations."""
from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from buyeros_api.studio_pilot.domain import validate_change, read_view
from test_studio_pilot_assistant import turn, PROJECT
from test_studio_pilot_domain import fixture, writer, viewer


def update(key="one", stage="evaluation"):
    return dict(id=key, kind="update", date="2026-12-14T01:00:00Z", stage=stage,
                note="Private tasting feedback", requirements="Private specs", questions="Who approves?",
                action="Ask the team", timing="next week", gaps=["feedback", "volume"], topics=["tasting"])


def deal(key="jasmine", name="Jasmine rice", buyer="B01"):
    return dict(id=key, name=name, buyerId=buyer, brandId="golden", buyerVersion=1, events=[update()])


def archive():
    a = fixture()
    a["rooms"][0]["opportunities"] = [deal(), deal("packs", "Retail packs")]
    return a


def test_independent_revisions_and_undo_do_not_touch_prior_snapshots():
    old = validate_change(writer, None, archive())
    new = deepcopy(old)
    events = new["rooms"][0]["opportunities"][0]["events"]
    events.append(dict(kind="draft", id="draft", date="2026-12-14T01:30:00Z",
                       subject="Private", body="Test", language="en"))
    events.append(dict(kind="undo", id="undo", date="2026-12-14T02:00:00Z", target="draft"))
    assert validate_change(writer, old, new) == new
    events[-1]["target"]="one"
    with pytest.raises(HTTPException):
        validate_change(writer, old, new)


@pytest.mark.parametrize("fault",["role","scope","buyer","version","rename","duplicate","delete","rewrite","unclassified","unknown"])
def test_isolate_history(fault):
    old=archive()
    new=deepcopy(old)
    items=new["rooms"][0]["opportunities"]
    actor=writer
    if fault=="role":
        actor=viewer
        items[0]["events"].append(update("extra"))
    if fault=="scope": items[0]["brandId"]="other"
    if fault=="buyer": items[0]["buyerId"]="B02"
    if fault=="version": items[0]["buyerVersion"]=2
    if fault=="rename": items[0]["name"]="Something else"
    if fault=="duplicate": items.append(deal("alias"," JASMINE  rice "))
    if fault=="delete": items.pop()
    if fault=="rewrite": items[0]["events"][0]["stage"]="won"
    if fault=="unclassified": items.append(deal("new","Other","B03"))
    if fault=="unknown": items[0]["events"].append(update("extra","converted"))
    with pytest.raises(HTTPException):
        validate_change(actor,old,new)


def test_visibility_loss_preserves_history_in_unrelated_saves():
    for policy in ({"revokedBuyers":["B01"]},{"buyerVersions":{"B01":2}},{"untaggedBuyers":["B01"]}):
        actor=SimpleNamespace(id=writer.id,role="operator",policy=policy)
        old=archive()
        visible=read_view(actor,old)
        assert not visible["rooms"][0].get("opportunities")
        assert validate_change(actor,old,visible)["rooms"][0]["opportunities"]==old["rooms"][0]["opportunities"]


def request(text, items=None, **kwargs):
    data=archive()["rooms"][0]["opportunities"] if items is None else items
    return turn(text, project={**PROJECT,"opportunities":data}, source=False, **kwargs)["assistant"]


@pytest.mark.parametrize("text,stage",[
    ("Longdan received samples for Jasmine rice and will taste them next week.", "evaluation"),
    ("Longdan 收到 Jasmine rice 樣辦，下星期會內部試食，想要報價。","evaluation"),
    ("Longdan wants a quote for Retail packs.", "quotation"),
    ("Longdan 想要 Retail packs 樣辦。","sample"),
    ("Longdan is negotiating terms on Jasmine rice.", "negotiation"),
    ("Longdan confirmed the order for Jasmine rice.", "won"),
    ("Longdan 拒絕咗 Retail packs 嘅報價。","lost"),
])
def test_updates_propose_only_known_stages(text,stage):
    a=request(text)
    item=a["opportunity"]
    assert item["stage"]==stage and item["intent"]=="update" and item["dealId"] in {"jasmine","packs"}
    assert not a["emails"] and a["buyerId"]=="B01"


@pytest.mark.parametrize("text",["Longdan 收到樣辦，下星期試食，想要細包裝報價。",
                                  "How likely is Longdan to order?","Show Longdan opportunities",
                                  "Draft a follow-up for Longdan."])
def test_multiple_deals_need_a_choice(text):
    assert not request(text)["opportunity"].get("dealId")


def test_no_unrequested_stage_or_recipient_change():
    assert not request("Longdan has not received samples for Jasmine rice.")["opportunity"].get("stage")
    assert not request("Longdan and Hoo Hing received samples.")["opportunity"].get("dealId")
    assert not request("Show opportunities for Acme, not Longdan.")["opportunity"].get("dealId")
    for kwargs in ({"temporary":True},{"write":False}):
        assert "opportunity" not in request("Show opportunities for Longdan",**kwargs)
    assert "opportunity" not in request("Draft a follow-up for Longdan.",[])


def test_named_new_opportunity_carries_forward_only_the_seller_update():
    a=request("Longdan 新增商機：泰國香米。買家收到樣辦，打算下星期試食，想知道細包裝嘅報價。", [])
    review=a["opportunity"]
    assert review["intent"]=="new" and review["title"]=="泰國香米"
    assert review["stage"]=="evaluation" and review["timing"]=="下星期"
    assert review["evidence"]=="買家收到樣辦，打算下星期試食，想知道細包裝嘅報價。"
    assert review["priority"] in ("feedback","volume","approver")
    assert {"price","small","samples","tasting"}==set(review["topics"])


def test_private_strategy_never_offers_a_closed_buyer_another_followup():
    closed=deal()
    closed["events"].append(update("lost","lost"))
    result=request("Draft a follow-up for Longdan on Jasmine rice.", [closed])
    assert result["opportunity"]["intent"]=="open"
    assert "priority" not in result["opportunity"]


def test_tentative_or_negative_language_is_not_a_confirmed_outcome():
    for text in ("Longdan may have placed an order for Jasmine rice.",
                 "Has Longdan confirmed the order for Jasmine rice?",
                 "Longdan 未收到 Jasmine rice 樣辦。",
                 "Longdan 可能已落單買 Jasmine rice。"):
        assert not request(text)["opportunity"].get("stage")


def test_scoped_suggestion_ignores_rejected_deals_and_unknown_counterparties():
    assert "buyerId" not in request("Show opportunities for Acme and Longdan")
    assert "buyerId" not in request("Longdan and Acme received samples.")


def test_next_action_never_sends_saved_notes_or_allows_arbitrary_advice():
    from buyeros_api.studio_pilot.go_transport import _payload
    calls=[]
    class Strategist:
        def complete(self, *, purpose, context, response_model, **kwargs):
            calls.append(purpose)
            data=_payload(purpose,context,response_model)
            assert b"Private" not in data and b"Jasmine rice" not in data
            assert set(context["options"])=={"feedback","volume"}
            return {"priority":"volume"}
    result=request("Longdan Jasmine rice 商機應該點跟進？",mode="live",backend=Strategist())
    assert result["mode"]=="live" and result["opportunity"]["priority"]=="volume"
    assert calls==["planner"]
    class Bad:
        def complete(self,**kwargs):
            return {"priority":"payment"}
    a=request("Longdan Jasmine rice 商機應該點跟進？",mode="live",backend=Bad())
    assert a["mode"]=="fallback" and a["opportunity"]["priority"]=="feedback"
