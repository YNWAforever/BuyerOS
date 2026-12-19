"""Existing buyer notes, consent boundaries and offline Go contracts."""
from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from buyeros_api.studio_pilot.domain import read_view, validate_change
from test_studio_pilot_assistant import turn, committed
from test_studio_pilot_domain import fixture, writer, viewer


@pytest.mark.parametrize("buyer,name", [("B01", "Longdan"), ("B02", "Hoo Hing")])
@pytest.mark.parametrize("text,topics,timing,draft", [
    ("頭先同 {} 開完會，佢哋想睇細包裝，仲想試食兩款米，下星期再跟進。", ["small","tasting"], "下星期", False),
    ("Meeting notes for {}. They need small packs and samples. Follow up next week and draft an email.",
     ["small","samples"], "next week", True),
    ("Just met {}. They want a tasting but no samples. Do not draft an email.", ["tasting"], "", False),
    ("{} 開完會，想要樣辦，唔使報價，幫我寫封英文跟進信。", ["samples"], "", True),
    ("Met with {} today. They asked about pricing and distributors.", ["price","distribution"], "", False),
    ("{} meeting notes: review packaging. Follow up tomorrow.", ["packaging"], "tomorrow", False),
    ("今日同 {} 傾完，想要 sample，下星期 follow up，draft an email", ["samples"], "下星期", True),
    ("{} meeting notes: no small packs, samples only.", ["samples"], "", False),
    ("{} wants smaller packs and a tasting. Follow up next Friday.", ["small","tasting"], "next Friday", False),
    ("{} 想試食，唔好寫跟進信", ["tasting"], "", False),
    ("Meeting recap for {}. Samples and pricing, no email yet.", ["samples","price"], "", False),
    ("{} 會議紀錄：唔要樣辦，想睇細包裝。", ["small"], "", False),
    ("{} asked for samples. Please draft a follow-up email.", ["samples"], "", True),
    ("{} 想要樣辦同細包裝，記住呢個偏好。", ["samples","small"], "", False),
    ("Just spoke to {} about distribution. Follow up next month.", ["distribution"], "next month", False),
])
def test_meeting_matrix(buyer, name, text, topics, timing, draft):
    result = turn(text.format(name), source=False)
    item = result["assistant"]["review"]
    assert result["buyerId"] == buyer and item["kind"] == "capture"
    assert set(item["topics"]) == set(topics) and item["timing"] == timing and item["draft"] == draft
    assert not result["assistant"]["emails"]


def test_ambiguity_and_protected_buyers():
    prior = committed(turn("Draft an email to Longdan."))
    for text in ("Just met Acme. They need samples.", "Meeting notes for Longdan and Hoo Hing. Samples."):
        result = turn(text, prior)
        assert result["assistant"]["review"]["kind"] == "choose"
        assert not result.get("buyerId")
    assert turn("Met Kwan Yick. They need samples.")["assistant"]["review"]["kind"] == "choose"
    assert "review" not in turn("Just met Longdan. They want samples.", write=False)["assistant"]
    assert "review" not in turn("Just met Longdan. They want samples.", temporary=True)["assistant"]


def test_recall_brand_rule_and_explicit_privacy():
    assert turn("What did Longdan ask for last time?")["assistant"]["review"]["kind"] == "recall"
    assert turn("上次同 Longdan 傾過啲咩？")["assistant"]["review"]["kind"] == "recall"
    assert turn("以後唔好一開始就講價錢，先了解客人需要。")["assistant"]["review"]["kind"] == "policy"
    assert not turn("Met Longdan. They need samples. Don't remember this.")["assistant"]["review"]["allowMemory"]


def test_live_planner_prioritizes_only_grounded_topics_without_saved_notes():
    from buyeros_api.studio_pilot.go_transport import _payload
    calls = []
    class Planner:
        def complete(self, *, purpose, context, response_model, **kwargs):
            calls.append(purpose)
            payload = _payload(purpose, context, response_model)
            assert b"hidden history" not in payload and b"Longdan" in payload
            return {"priority":"tasting"}
    result = turn("Just met Longdan. They want samples and a tasting.", {"id":"test","log":[{"text":"hidden history"}]},
                  source=False, mode="live", backend=Planner())
    assert calls == ["planner"] and result["assistant"]["mode"] == "live"
    assert result["assistant"]["review"]["topics"] == ["tasting","samples"]


def test_new_chat_uses_only_the_named_buyers_confirmed_notes_for_followups():
    from test_studio_pilot_assistant import PROJECT
    scoped = {**PROJECT, "rememberedBuyers": {"B01"}}
    for text in ("Draft a follow-up for Longdan.", "幫 Longdan 寫封英文跟進信。"):
        plan = turn(text, project=scoped, source=False)
        assert plan["assistant"]["review"]["kind"]=="recall" and plan["assistant"]["review"]["draft"]
        assert plan["buyerId"]=="B01" and not plan["assistant"]["emails"]
    for text in ("Draft a follow-up for Hoo Hing.", "Draft an introduction to Longdan.",
                 "Translate the Longdan follow-up to English."):
        assert "review" not in turn(text,project=scoped,source=False)["assistant"]


def test_reject_ambiguous_references_and_unverified_priorities():
    prior = committed(turn("Draft an email to Longdan."))
    for text in ("Just met with Acme. They want samples.", "I met Acme. They need a tasting.",
                 "What did Acme ask for last time?"):
        result = turn(text, prior)["assistant"]
        assert result["review"]["kind"]=="choose" and "buyerId" not in result

    class Wrong:
        def complete(self, **kwargs):
            return {"priority":"price"}
    result=turn("Just met Longdan. They want samples.",mode="live",backend=Wrong())["assistant"]
    assert result["mode"]=="fallback" and result["review"]["topics"]==["samples"]


def test_mixed_positive_and_negative_clauses_do_not_reverse_requests():
    review=turn("Met Longdan. They need samples and do not want pricing. Draft a follow-up in English.")["assistant"]["review"]
    assert review["topics"]==["samples"] and review["draft"]
    review=turn("Met Longdan. They want a tasting. Do not write an email yet.")["assistant"]["review"]
    assert not review["draft"]


@pytest.mark.parametrize("text",[
    "Remember that Longdan prefers small packs.",
    "記住 Longdan 鍾意細包裝。",
    "Longdan 偏好 small packs，記低佢。",
])
def test_buyer_preferences_require_confirmation(text):
    plan=turn(text,source=False)
    assert plan["assistant"]["review"]["topics"]==["small"]
    assert plan["assistant"]["review"]["kind"]=="capture"
    assert plan["buyerId"]=="B01"


def test_no_stale_buyer_for_unknown_recipients_or_disabled_memory():
    old=committed(turn("Draft an email to Longdan."))
    old["meeting"]={"buyerId":old["activeId"]}
    for text in ("Draft a follow-up for acme.", "What did Acme tell them last time?"):
        plan=turn(text,old)
        assert plan.get("buyerId") is None
    assert "review" not in turn("Draft a follow-up for Longdan.",source=False)["assistant"]


def test_private_scope_hidden_recovery_and_version_checks():
    old = fixture()
    note = dict(brandId="golden",buyerId="B01",buyerVersion=1,topics=["small"],detail="Small packs",
                action="Ask for sizes",timing="next week",done=False,date="2026-12-14")
    old["rooms"][0]["buyerNotes"] = [note]
    assert validate_change(writer,None,old) == old
    for key, value in [("brandId","harbour"),("buyerId","B03"),("buyerVersion",2),("topics",["invalid"])]:
        candidate = deepcopy(old)
        candidate["rooms"][0]["buyerNotes"][0][key] = value
        with pytest.raises(HTTPException):
            validate_change(writer,None,candidate)
    with pytest.raises(HTTPException):
        validate_change(viewer,None,old)
    for policy in ({"revokedBuyers":["B01"]},{"buyerVersions":{"B01":2}},{"untaggedBuyers":["B01"]}):
        actor=SimpleNamespace(id="sam",role="operator",policy=policy)
        visible=read_view(actor,old)
        assert not visible["rooms"][0].get("buyerNotes")
        assert validate_change(actor,old,visible)["rooms"][0]["buyerNotes"] == [note]


@pytest.mark.parametrize("text",[
    "Just met Acme, not Longdan. They want samples. Draft a follow-up.",
    "Just met Acme. They need packaging like Longdan.",
    "Meeting notes for Acme and Longdan. They want samples.",
    "頭先同 Acme 開完會，唔係 Longdan，想睇細包裝。",
    "Just met Longdan and Acme. They want samples.",
])
def test_unknown_or_excluded_meeting_participant_requires_an_explicit_buyer(text):
    plan=turn(text,source=False)
    assert plan["assistant"]["review"]["kind"]=="choose" and "buyerId" not in plan


def test_private_notes_hidden_on_version_change_do_not_block_a_current_note():
    data=fixture()
    old=dict(brandId="golden",buyerId="B01",buyerVersion=1,topics=["samples"],detail="old version",
             action="Check samples",timing="",date="2026-12-14",done=False)
    data["rooms"][0]["buyerNotes"]=[old]
    actor=SimpleNamespace(id="sam",role="operator",policy={"buyerVersions":{"B01":2}})
    view=read_view(actor,data)
    current=dict(old,buyerVersion=2,detail="current version")
    view["rooms"][0]["buyerNotes"]=[current]
    merged=validate_change(actor,data,view)
    assert old in merged["rooms"][0]["buyerNotes"]
    assert read_view(actor,merged)["rooms"][0]["buyerNotes"]==[current]
