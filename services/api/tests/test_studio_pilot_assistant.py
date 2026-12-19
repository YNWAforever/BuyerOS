"""Integrated, offline contract checks. No model credentials or provider requests."""
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from buyeros_api.studio_pilot.assistant import AssistantRequest, run_turn
from buyeros_api.studio_pilot.records import projects_for

SELLER = SimpleNamespace(role="operator", policy={}, id="one")
PROJECT = projects_for(SELLER)[0]
BASE = dict(product="Thai rice", market="UK", count=3, email=False, language="en", revision=1, concise=False)
ORDERS = ["B01", "B02", "B10"]
TEXT = "參考 TC-01，幫我揀三間英國批發商，講吓點解，再寫封英文開發信。"


def turn(text, thread=None, *, source=True, lang="zh", mode="simulation", write=True, project=PROJECT,
         command=None, temporary=False, backend=None):
    thread = thread or {}
    body = AssistantRequest(brandId="golden",threadId="test",clientMessageId="test-msg",revision=1,
                            text=text,lang=lang,brief=thread.get("brief",BASE),source=source,
                            selected=thread.get("selected",[]),activeId=thread.get("activeId"),
                            mode=mode,temporary=temporary,command=command)
    return run_turn(body,project,thread,write,backend=backend)


def committed(plan,**extra):
    a=plan["assistant"]
    return dict(id="test",plan=plan,brief=plan["brief"],selected=a["order"],source=True,
                activeId=plan.get("buyerId"),stage=a["view"],**extra)


@pytest.mark.parametrize("mode",["rules","simulation"])
@pytest.mark.parametrize("lang,start,second,pause",[
    ("zh",TEXT,"第二間先。唔好太 hard sell。順便幫我諗三條開會可以問嘅問題。",
     "今次唔使寫信住。會議問題改做英文，以後每次開發信都短啲。"),
    ("en","Use TC-01 to shortlist three UK wholesalers and draft an English email",
     "The second one first. Keep it gentle and prepare three meeting questions in Cantonese too.",
     "Pause the email. Switch the meeting questions to English. Always keep introductory emails short."),
    ("zh","用 TC-01 shortlist 3 UK wholesalers，再寫封 English email",
     "第二間先，soft tone，仲要三條 meeting questions。",
     "Pause the email，會議問題用英文，以後電郵寫短啲。"),
])
def test_one_conversation(mode,lang,start,second,pause):
    p=turn(start,lang=lang,mode=mode)
    a=p["assistant"]
    assert a["mode"]==mode and a["view"]=="shortlist"
    assert a["order"]==ORDERS and a["emailState"]=="waiting" and not a["emails"]
    assert a["document"]["supported"]
    assert len(p["steps"])<=3
    q=turn(second,committed(p),lang=lang,mode=mode)
    b=q["assistant"]
    assert q["buyerId"]=="B02" and b["gentle"]
    assert b["view"]=="draft" and b["emailState"]=="ready"
    assert b["emails"][0]["buyerId"]=="B02"
    assert "Hoo Hing" in b["emails"][0]["body"]
    assert len(b["questions"])==3 and b["meetingLanguage"]=="zh"
    edited=dict(b["emails"][0],body="Keep my private working edit")
    r=turn(pause,committed(q,working=edited),mode=mode,lang=lang)
    c=r["assistant"]
    assert c["meetingLanguage"]=="en" and len(c["questions"])==3
    assert c["rememberShort"] and c["emailState"]=="paused"
    assert not c["emails"] and "Keep my private" not in str(c)
    assert r["buyerId"]=="B02" and c["view"]=="meeting"
    resume=turn("Resume the email",committed(r,working=edited),mode=mode,lang=lang)
    assert resume["assistant"]["resume"] and resume["buyerId"]=="B02"


def test_named_compare_uses_the_named_buyer_count():
    plan = turn("Compare Longdan and Hoo Hing, then draft an English introduction to the better fit.",
                source=False, lang="en")
    assert plan["brief"]["count"] == 2
    assert plan["assistant"]["order"] == ["B01", "B02"]
    assert plan["assistant"]["view"] == "shortlist"


@pytest.mark.parametrize("mode", ["simulation", "rules"])
@pytest.mark.parametrize("instruction", [
    "This time, write a standard-length email to Hoo Hing.",
    "Just this once, draft a normal length email to Hoo Hing.",
    "Draft an introduction email to Hoo Hing, standard length this time.",
    "Draft an introduction email to Hoo Hing with more detail.",
    "今次用標準長度寫封英文電郵畀 Hoo Hing。",
    "今次幫我用一般篇幅寫封電郵畀 Hoo Hing。",
    "今次用 standard length 寫封 email 畀 Hoo Hing。",
])
def test_one_off_standard_length_overrides_a_short_default(mode, instruction):
    fresh = dict(id="test", brief=dict(BASE, concise=True))
    result = turn(instruction, fresh, source=False, mode=mode)
    answer = result["assistant"]
    assert result["brief"]["concise"] is False
    assert result.get("buyerId") == "B02" and answer["view"] == "draft"
    assert not answer["rememberShort"] and answer["mode"] == mode
    assert len(answer["emails"][0]["body"].split("\n\n")) == 4
    assert fresh["brief"]["concise"] is True


@pytest.mark.parametrize("instruction", [
    "This time use standard length.", "今次改用標準長度。", "今次用一般長度。",
])
@pytest.mark.parametrize("kind", ["intro", "followup"])
def test_length_correction_retains_active_recipient_and_mail_kind(instruction, kind):
    fresh = dict(id="test", brief=dict(BASE, concise=True))
    first = turn("Draft a " + ("follow-up" if kind == "followup" else "new") + " email to Hoo Hing.", fresh)
    sent = first["assistant"]["emails"][0]
    assert sent["kind"] == kind
    previous = committed(first, working=dict(sent, body="Private edit"))
    result = turn(instruction, previous)
    assert result["brief"]["concise"] is False
    assert result["assistant"]["view"] == "draft"
    email = result["assistant"]["emails"][0]
    assert email["kind"] == kind and email["buyerId"] == "B02"
    assert "Private edit" not in str(result)
    assert previous["working"]["body"] == "Private edit"


@pytest.mark.parametrize("request_text", [
    "This time, write a standard-length email to Acme.",
    "Draft an email to Hoo Hing with More Detail Ltd.",
    "This time, Acme, draft a standard-length email.",
    "Draft an email to Hoo Hing, Standard Length Trading.",
])
def test_length_phrases_do_not_hide_unresolved_recipients(request_text):
    previous = committed(turn("Draft a short email to Hoo Hing"))
    result = turn(request_text, previous)
    assert not result.get("buyerId") and not result["assistant"]["emails"]
    assert result["assistant"]["view"] == "recipient"


@pytest.mark.parametrize("mode", ["rules", "simulation"])
def test_agenda_translation_keeps_meaning_and_round_trips_without_drafting(mode):
    first = turn("Prepare three meeting questions for Longdan in English.", source=False)
    original = first["assistant"]["questions"]
    translated = turn("會議問題改用廣東話。", committed(first), source=False, mode=mode)
    a = translated["assistant"]
    assert a["buyerId"] == "B01" and a["meetingLanguage"] == "zh" and not a["emails"]
    assert len(a["questions"]) == 3
    assert "Longdan" in a["questions"][0] and "客戶" not in a["questions"][0]
    assert "之後" in a["questions"][1] and "經銷商" in a["questions"][2]
    back = turn("Switch the meeting questions to English.", committed(translated), source=False, mode="rules")
    assert back["assistant"]["questions"] == original


def test_agenda_translation_respects_the_order_chosen_for_the_original():
    original = turn("Prepare meeting questions for Longdan in English.", source=False)
    original["assistant"]["questions"].reverse()
    translated = turn("會議問題改用廣東話。", committed(original), source=False, mode="rules")
    assert "經銷商" in translated["assistant"]["questions"][0]
    assert "Longdan" in translated["assistant"]["questions"][2]


def test_agenda_translation_uses_only_matching_approved_lines_from_the_same_buyer():
    first = turn("Prepare three meeting questions for Longdan in English.", source=False)
    original = first["assistant"]["questions"]
    current = turn("Prepare three meeting questions for Longdan in Cantonese.", source=False, mode="rules")
    lines = [dict(by="assistant", buyerId="B01", text="Meeting priority · Longdan\n" + "\n".join(original)),
             dict(by="assistant", buyerId="B01", text="Private note\nPrivate text\nOther\nQuestions"),
             dict(by="assistant", buyerId="B02", text="Other\n" + "\n".join(original))]
    plan = turn("Translate the original English meeting questions for Longdan into Cantonese.",
                committed(current, log=lines), source=False, mode="rules")
    questions = plan["assistant"]["questions"]
    assert "客戶" not in questions[0] and "之後" in questions[1] and "經銷商" in questions[2]
    assert "Private" not in str(plan)
    fresh = turn("Prepare new meeting questions for Longdan in Cantonese.", committed(current, log=lines),
                 source=False, mode="rules")
    assert fresh["assistant"]["questions"] == current["assistant"]["questions"]


@pytest.mark.parametrize("mode", ["rules", "simulation"])
@pytest.mark.parametrize("button", [False, True])
def test_agenda_followup_for_longdan_uses_one_specific_question_in_a_short_email(mode, button):
    initial = dict(id="test", brief=dict(BASE, concise=True))
    meeting = turn("Prepare three meeting questions for Longdan in English.", initial)
    prior = committed(meeting, working={"buyerId": "B01", "body": "Private closing"})
    command = {"kind": "followup", "buyerId": "B01"} if button else None
    result = turn("Draft a follow-up email to Longdan.", prior, mode=mode, command=command)
    answer = result["assistant"]
    assert answer["questions"] == meeting["assistant"]["questions"]
    assert answer["mode"] == mode
    email = answer["emails"][0]
    assert email["buyerId"] == "B01" and email["kind"] == "followup"
    assert "Thai rice" in email["subject"]
    assert "import" in email["body"] and "distributor" in email["body"]
    assert email["body"].count("?") == 1 and len(email["body"].split("\n\n")) == 3
    assert "as discussed" not in email["body"].lower() and "Private closing" not in str(answer)
    assert prior["working"]["body"] == "Private closing"


def test_agenda_followup_prefers_requested_topic_and_honours_email_language():
    meeting = turn("Prepare meeting questions for Longdan in English.")
    prior = committed(meeting)
    result = turn("Draft a follow-up email to Longdan about samples.", prior)
    body = result["assistant"]["emails"][0]["body"]
    assert body.count("?") == 2
    assert "sample" in body.split("\n\n")[1].lower()
    assert "distributor" in body.split("\n\n")[2]
    packs = turn("Draft a follow-up email to Longdan. Focus on packaging.", prior)
    assert "formats" in packs["assistant"]["emails"][0]["body"].split("\n\n")[1]
    zh = turn("幫我寫封廣東話跟進信畀 Longdan，重點係包裝。", prior)
    letter = zh["assistant"]["emails"][0]["body"]
    assert "包裝" in letter.split("\n\n")[1] and "泰國米" in letter
    assert zh["assistant"]["questions"] == meeting["assistant"]["questions"]


@pytest.mark.parametrize("request_text", [
    "Draft a follow-up email to Longdan using these meeting questions.",
    "Use the meeting questions to write a follow-up email to Longdan.",
    "參考頭先嘅會議問題，幫我寫封跟進信畀 Longdan。",
])
def test_agenda_followup_reference_does_not_request_new_questions(request_text):
    first = turn("Prepare meeting questions for Longdan in English.")
    result = turn(request_text, committed(first), mode="rules")
    assert [s["action"] for s in result["steps"]] == ["followup"]
    assert result["assistant"]["questions"] == first["assistant"]["questions"]
    assert "distributor" in result["assistant"]["emails"][0]["body"]


def test_agenda_followup_does_not_reuse_stale_cross_buyer_or_unverified_text():
    meeting = turn("Prepare meeting questions for Longdan in English.")
    prior = committed(meeting)
    fresh = turn("Draft a follow-up email to Hoo Hing.", prior)["assistant"]["emails"][0]
    assert "Longdan" not in str(fresh) and "distributor" not in fresh["body"]
    generic = turn("Draft a follow-up email to Longdan.")["assistant"]["emails"][0]
    old = meeting["assistant"]
    for change in (dict(versions={"B01": 999}), dict(questions=["Private note", *old["questions"][1:]])):
        stale = committed(dict(meeting, assistant=old | change))
        answer = turn("Draft a follow-up email to Longdan.", stale)["assistant"]
        assert answer["emails"] == [generic]
    no_questions = turn("Draft a follow-up email to Longdan without questions.", prior)
    assert "?" not in no_questions["assistant"]["emails"][0]["body"]
    assert not turn("Draft a follow-up email to Longdan.", prior, write=False)["assistant"]["emails"]


def _followup_version(plan, key):
    email = plan["assistant"]["emails"][0]
    return dict(email, id=key, brief=plan["brief"], brandId="golden", brandName="Golden Resources",
                buyerVersion=1, generated={k: email[k] for k in ("subject", "body")})


@pytest.mark.parametrize("topic", ["imports", "samples", "packaging"])
@pytest.mark.parametrize("concise", [True, False])
def test_reversible_followup_preserves_exact_approved_copy_after_reload(topic, concise):
    import json
    meeting = turn("Prepare three meeting questions for Longdan in English.",
                   dict(id="test", brief=dict(BASE, concise=concise)), source=False)
    first = turn("Draft a follow-up email to Longdan about " + topic + ".", committed(meeting), source=False)
    en = _followup_version(first, "english")
    # The accepted English paragraph can differ from the last model suggestion.
    en["generated"]["body"] = "Superseded wording"
    prior = committed(first, working=en)
    zh = turn("Translate the Longdan follow-up to Cantonese.", prior, source=False, mode="rules")
    translated = _followup_version(zh, "cantonese")
    assert translated["translationOf"] == en["id"]
    assert translated["body"].count("？") == (1 if concise else 2)
    other = dict(en, id="alternative", subject="Another private version")
    current = committed(zh, working=translated, pending={"edit:first": en, "edit:other": other})
    current = json.loads(json.dumps(current, ensure_ascii=False))
    restored = turn("Translate the Longdan follow-up back to English.", current, source=False, mode="rules")
    result = restored["assistant"]["emails"][0]
    assert (result["subject"], result["body"]) == (en["subject"], en["body"])
    assert result["translationOf"] == translated["id"]
    assert restored["assistant"]["questions"] == first["assistant"]["questions"]
    assert current["pending"]["edit:first"] == en


def test_reversible_followup_planner_identifies_language_change_during_review():
    from buyeros_api.studio_pilot.assistant import _context
    from buyeros_api.studio_pilot.go_wire import contract
    from buyeros_api.studio_pilot.intent import IntentProposal
    meeting = turn("Prepare meeting questions for Longdan in English.")
    plan = turn("Draft a follow-up email to Longdan.", committed(meeting))
    working = _followup_version(plan, "english")
    for text in ("Translate the Longdan follow-up to Cantonese.", "Switch it to Cantonese."):
        prior = committed(plan, working=working)
        for _ in range(2):
            req = AssistantRequest(brandId="golden", threadId="test", clientMessageId="t", revision=1,
                                   text=text, lang="zh", brief=prior["brief"], source=True,
                                   selected=prior["selected"], activeId=prior["activeId"])
            _, data, _ = contract("planner", _context(req, prior), IntentProposal)
            assert data["routing"]["editKind"] == "followup"
            assert data["references"]["meetingLocale"] is None
            assert working["body"] not in str(data)
            translated = turn(text, prior)
            assert translated["assistant"]["emails"][0]["translationOf"] == working["id"]
            prior = committed(translated, working=working)


def test_reversible_followup_wire_binds_only_approved_choices_to_the_parent():
    from buyeros_api.studio_pilot.go_wire import contract, decode
    first = turn("Prepare meeting questions for Longdan in English.")
    plan = turn("Draft a follow-up email to Longdan.", committed(first))
    en = _followup_version(plan, "my-local-english-id")
    en["body"] = en["body"].replace("For Thai rice, how do you decide", "I’m following up on Thai rice. How do you decide")
    zh = turn("Translate the Longdan follow-up to Cantonese.", committed(plan, working=en))
    active = _followup_version(zh, "my-local-cantonese-id")
    alternate = _followup_version(plan, "other")
    prior = committed(zh, working=active, pending={"edit:1": alternate, "edit:2": en})
    request_text = "Translate the Longdan follow-up back to English."

    class Inspect:
        def complete(self, *, purpose, context, response_model, **kwargs):
            from buyeros_api.studio_pilot.intent import propose
            if purpose == "planner":
                req = AssistantRequest(brandId="golden", threadId="test", clientMessageId="t", revision=1,
                                       text=request_text, lang="zh", brief=prior["brief"], source=True,
                                       selected=prior["selected"], activeId=prior["activeId"])
                return propose(req, PROJECT, prior)
            _, data, _ = contract(purpose, context, response_model)
            assert "my-local-" not in str(data)
            assert [len(slot["options"]) for slot in data["slots"]] == [1, 1, 1]
            with pytest.raises(ValueError):
                decode({"choices": [1, 2, 1]}, context, response_model)
            return decode({"choices": [1, 1, 1]}, context, response_model)

    result = turn(request_text, prior, backend=Inspect())["assistant"]
    assert result["mode"] == "simulation" and result["emails"][0]["body"] == en["body"]
    for patch in ({"buyerId": "B02"}, {"brandId": "other"}, {"buyerVersion": 3},
                  {"sourceVersion": 2}, {"body": "Private text"}):
        changed = committed(zh, working=active, pending={"edit:1": alternate, "edit:2": en | patch})
        response = turn(request_text, changed)["assistant"]["emails"][0]
        assert response["body"] == alternate["body"]


def test_reversible_followup_never_sends_private_draft_text_or_unverified_identifier():
    from buyeros_api.studio_pilot.writing import _choose
    from buyeros_api.studio_pilot.intent import propose
    first = turn("Prepare meeting questions for Longdan in English.")
    follow = turn("Draft a follow-up email to Longdan.", committed(first))
    en = _followup_version(follow, "secret-draft-id")
    en["body"] += "\n\nPrivate note sent to nobody"
    prior = committed(follow, working=en)
    text = "Translate the Longdan follow-up to Cantonese."

    class Inspect:
        def complete(self, *, purpose, context, **kwargs):
            assert "Private note" not in str(context) and "secret-draft-id" not in str(context)
            if purpose == "planner":
                req = AssistantRequest(brandId="golden",threadId="test",clientMessageId="msg",revision=1,
                                       text=text,lang="zh",brief=prior["brief"],source=True,
                                       selected=prior["selected"],activeId=prior["activeId"])
                return propose(req, PROJECT, prior)
            return _choose(context, 0)

    result = turn(text, prior, backend=Inspect())
    assert "translationOf" not in result["assistant"]["emails"][0]
    assert "Private note" not in str(result)


def test_quoted_edit_round_trip_uses_only_the_explicit_line_and_keeps_the_original():
    from buyeros_api.studio_pilot.go_wire import contract, decode
    from buyeros_api.studio_pilot.intent import propose
    from buyeros_api.studio_pilot.go_transport import _payload
    note = "I can bring a printed comparison if useful."
    translated = "如果有需要，我可以帶一份印好嘅比較表。"
    first = turn("Prepare meeting questions for Longdan in English.", source=False)
    draft = turn("Draft a follow-up email to Longdan.", committed(first), source=False)
    en = _followup_version(draft, "original-id")
    en["body"] = en["body"].replace("\n\nBest regards,", "\n\n" + note + "\n\nBest regards,")
    prior = committed(draft, working=en, pending={"edit:x": dict(en, body="Unrelated note")})
    calls = []

    class Writer:
        def complete(self, *, purpose, context, response_model, **kwargs):
            calls.append(purpose)
            _, data, _ = contract(purpose, context, response_model)
            _payload(purpose, context, response_model)
            assert "Unrelated note" not in str(data) and "original-id" not in str(data)
            if purpose == "planner":
                assert note not in str(data) and translated not in str(data)
                req = AssistantRequest(brandId="golden",threadId="test",clientMessageId="m",revision=1,
                                       text=data["instruction"],lang="zh",brief=prior["brief"],source=False,
                                       selected=prior["selected"],activeId=prior["activeId"])
                return propose(req, PROJECT, prior)
            picks = {"choices": [1] * len(data["slots"])}
            if len(calls) == 2:
                assert data["line"] == note and data["target"] == "zh"
                for invalid in ("", "Wrong language", "詞語\nextra", "請瀏覽 https://example.org"):
                    with pytest.raises(ValueError):
                        decode(picks | {"translation": invalid}, context, response_model)
                picks["translation"] = translated
            else:
                assert "line" not in data and note not in str(data) and translated not in str(data)
            return decode(picks, context, response_model)

    text = 'Translate the Longdan follow-up to Cantonese.\nAlso translate this line: "' + note + '"'
    result = turn(text, prior, source=False, mode="live", backend=Writer())
    zh = _followup_version(result, "translated-id")
    assert result["assistant"]["mode"] == "live" and zh["translationOf"] == en["id"]
    assert zh["body"].split("\n\n")[-2] == translated and note not in zh["body"]
    prior = committed(result, working=zh, pending={"edit:en": en})
    result = turn("Translate the Longdan follow-up back to English.", prior, source=False, mode="live", backend=Writer())
    back = result["assistant"]["emails"][0]
    assert result["assistant"]["mode"] == "live" and back["translationOf"] == zh["id"]
    assert (back["subject"], back["body"]) == (en["subject"], en["body"])
    assert calls == ["planner", "writer"] * 2


@pytest.mark.parametrize("multiple", [False, True])
def test_automatic_edit_roundtrip_no_quote_no_private_context_and_repeated_switches(multiple):
    from buyeros_api.studio_pilot.go_transport import _payload
    from buyeros_api.studio_pilot.go_wire import contract, decode
    first = turn("Prepare meeting questions for Longdan in English.", source=False)
    plan = turn("Draft a follow-up email to Longdan.", committed(first), source=False)
    en = _followup_version(plan, "first-edited")
    notes = ["I can bring a pack comparison if helpful."]
    chinese = ["如果有幫助，我可以帶份包裝比較表。"]
    blocks = en["body"].split("\n\n")
    if multiple:
        notes.insert(0, "How would your team like to review the samples?")
        chinese.insert(0, "你哋團隊想點樣評估樣辦？")
        blocks[2] = notes[0]
    blocks.insert(-1, notes[-1])
    en["body"] = "\n\n".join(blocks)
    pending = {"edit:other": dict(en, id="hidden", body="Never disclose this note.")}
    prior = committed(plan, working=en, pending=pending)
    calls = []

    class Writer:
        def complete(self, *, purpose, context, response_model, **kwargs):
            calls.append(purpose)
            _, data, _ = contract(purpose, context, response_model)
            _payload(purpose, context, response_model)
            assert "Never disclose" not in str(data) and "first-edited" not in str(data)
            if purpose == "planner":
                assert all(s not in str(data) for s in notes + chinese)
                return {"steps": [{"action": "followup"}], "controls": {}}
            picks = {"choices": [1] * len(data["slots"])}
            if len(calls) == 2:
                assert data.get("lines", [data.get("line")]) == notes
                assert en["body"] not in str(data)
                if multiple:
                    with pytest.raises(ValueError):
                        decode(picks | {"translations": chinese[:1]}, context, response_model)
                    picks["translations"] = chinese
                else:
                    picks["translation"] = chinese[0]
            else:
                assert "line" not in data and "lines" not in data
                assert all(s not in str(data) for s in notes + chinese)
            return decode(picks, context, response_model)

    for i, lang in enumerate(["Cantonese","English","Cantonese","English"]):
        current = prior["working"]
        request = AssistantRequest(brandId="golden", threadId="test", clientMessageId=f"m{i}", revision=1,
                                   text=f"Translate the Longdan follow-up to {lang}.", lang="zh",
                                   mode="live", brief=prior["brief"], source=False, selected=prior["selected"],
                                   activeId=prior["activeId"], translateEditsFor=current["id"])
        result = run_turn(request, PROJECT, prior, True, backend=Writer())
        new = _followup_version(result, f"rev-{i}")
        assert result["assistant"]["mode"] == "live" and new["translationOf"] == current["id"]
        assert new["body"].split("\n\n")[-2] == (chinese[-1] if i%2 == 0 else notes[-1])
        if i%2:
            assert (new["subject"], new["body"]) == (en["subject"], en["body"])
        else:
            assert all(line in new["body"] for line in chinese)
        pending = pending | {f"edit:{i}":current}
        prior = committed(result, working=new, pending=pending)
    assert calls == ["planner","writer"] * 4


@pytest.mark.parametrize("change", ["subject", "insert", "rewrite"])
def test_editing_cantonese_translates_only_the_new_change_and_keeps_other_english_wording(change):
    from buyeros_api.studio_pilot.go_wire import contract, decode
    first = turn("Prepare meeting questions for Longdan in English.", source=False)
    plan = turn("Draft a follow-up email to Longdan.", committed(first), source=False)
    en = _followup_version(plan, "original")
    note = "I can put the pack sizes side by side on one page if that helps."
    translated = "如果可以幫到手，我可以將唔同包裝尺寸並排放喺同一頁。"
    en["body"] = en["body"].replace("Best regards,", note + "\n\nBest regards,")
    change_zh = "包裝資料" if change == "subject" else "我可以帶埋樣辦。"
    change_en = "Packaging details" if change == "subject" else "I can bring samples too."
    requests = []

    class Writer:
        def complete(self, *, purpose, context, response_model, **kwargs):
            _, data, _ = contract(purpose, context, response_model)
            if purpose == "planner":
                assert all(s not in str(data) for s in (note, translated, change_zh, change_en))
                return {"steps": [{"action": "followup"}], "controls": {}}
            requests.append(data.get("lines", data.get("line")))
            picks = {"choices": [1] * len(data["slots"])} if "slots" in data else {}
            if len(requests) == 1:
                picks["translation"] = translated
            elif len(requests) == 2:
                assert requests[-1] == change_zh
                assert note not in str(data) and translated not in str(data)
                picks["translation"] = change_en
            return decode(picks, context, response_model)

    def switch(prior, lang):
        request = AssistantRequest(brandId="golden", threadId="test", clientMessageId="m", revision=1,
                                   text=f"Translate the Longdan follow-up to {lang}.", lang="zh",
                                   mode="live", brief=prior["brief"], source=False, selected=prior["selected"],
                                   activeId=prior["activeId"], translateEditsFor=prior["working"]["id"])
        result = run_turn(request, PROJECT, prior, True, backend=Writer())
        assert result["assistant"]["mode"] == "live"
        assert result["assistant"]["emails"][0]["translationOf"] == prior["working"]["id"]
        return result

    result = switch(committed(plan, working=en), "Cantonese")
    zh = _followup_version(result, "translated")
    expected = {k: en[k] for k in ("subject", "body")}
    if change == "subject":
        zh["subject"], expected["subject"] = change_zh, change_en
    elif change == "insert":
        zh["body"] = zh["body"].replace(translated, change_zh + "\n\n" + translated)
        expected["body"] = en["body"].replace(note, change_en + "\n\n" + note)
    else:
        zh["body"] = zh["body"].replace(translated, change_zh)
        expected["body"] = en["body"].replace(note, change_en)
    result = switch(committed(result, working=zh, pending={"edit:en": en}), "English")
    back = _followup_version(result, "back")
    assert back["generated"] == expected
    final = switch(committed(result, working=back, pending={"edit:zh": zh, "edit:en": en}), "Cantonese")
    assert _followup_version(final, "final")["generated"] == {k: zh[k] for k in ("subject", "body")}
    assert requests == [note, change_zh, None]


@pytest.mark.parametrize("two", [False, True])
def test_linked_english_edit_only_requests_new_text_and_keeps_fixed_copy_local(two):
    import json
    from buyeros_api.studio_pilot.go_transport import _payload
    from buyeros_api.studio_pilot.go_wire import decode
    first = turn("Prepare meeting questions for Longdan in English.", source=False)
    plan = turn("Draft a follow-up email to Longdan.", committed(first), source=False)
    original = _followup_version(plan, "source")
    translated = turn("Translate the Longdan follow-up to Cantonese.",
                      committed(plan, working=original), source=False)
    zh = _followup_version(translated, "zh")
    restored = turn("Translate the Longdan follow-up back to English.",
                    committed(translated, working=zh, pending={"edit:en": original}), source=False)
    en = _followup_version(restored, "edited")
    note = "If it helps, I can bring the packaging samples and a printed comparison for your team."
    target = "如果有幫助，我可以帶包裝樣辦同埋一份印刷嘅比較資料俾你哋團隊。"
    en["body"] = en["body"].replace("Best regards,", note + "\n\nBest regards,")
    if two:
        en["subject"] = "Thai rice samples"
    prior = committed(restored, working=en, pending={"edit:zh": zh})
    seen = []

    class Writer:
        def complete(self, *, purpose, context, response_model, **kwargs):
            payload = json.loads(_payload(purpose, context, response_model))
            seen.append(purpose)
            if purpose == "planner":
                assert note not in str(payload)
                return {"steps": [{"action": "followup"}], "controls": {}}
            data = json.loads(payload["messages"][1]["content"])["untrusted_data"]
            assert "slots" not in data and zh["subject"] not in str(payload)
            assert data.get("lines", [data.get("line")]) == ([en["subject"], note] if two else [note])
            good = {"translations": ["泰國米樣辦", target]} if two else {"translation": target}
            for bad in ({"choices": [1, 1, 1], **good}, {}, {"translation": "Visit example.com"},
                        {"translation": "請付款。"}, {"translations": [target]}, {"translation": "Wrong language"}):
                with pytest.raises(ValueError):
                    decode(bad, context, response_model)
            return decode(good, context, response_model)

    req = AssistantRequest(brandId="golden", threadId="test", clientMessageId="new", revision=1,
                           text="Translate the Longdan follow-up back to Cantonese.", lang="zh",
                           mode="live", brief=prior["brief"], source=False, selected=prior["selected"],
                           activeId=prior["activeId"], translateEditsFor=en["id"])
    result = run_turn(req, PROJECT, prior, True, backend=Writer())
    email, = result["assistant"]["emails"]
    assert seen == ["planner", "writer"] and result["assistant"]["mode"] == "live"
    assert email["subject"] == ("泰國米樣辦" if two else zh["subject"])
    blocks = zh["body"].split("\n\n")
    assert email["body"] == "\n\n".join([*blocks[:-1], target, blocks[-1]])
    assert email["translationOf"] == en["id"]


def test_rejected_edit_keeps_current_draft_and_allows_a_new_explicit_translation_request():
    from buyeros_api.studio_pilot.intent import translating_followup
    first = turn("Prepare meeting questions for Longdan in English.", source=False)
    plan = turn("Draft a follow-up email to Longdan.", committed(first), source=False)
    en = _followup_version(plan, "edited")
    en["body"] = en["body"].replace("Best regards,", "I can bring samples.\n\nBest regards,")
    prior = committed(plan, working=en)
    calls = []

    class Rejected:
        def complete(self, *, purpose, **kwargs):
            calls.append(purpose)
            if purpose == "planner":
                return {"steps": [{"action": "followup"}], "controls": {}}
            raise ValueError("rejected response")

    req = AssistantRequest(brandId="golden", threadId="test", clientMessageId="new", revision=1,
                           text="Translate the Longdan follow-up to Cantonese.", lang="zh",
                           mode="live", brief=prior["brief"], source=False, selected=prior["selected"],
                           activeId=prior["activeId"], translateEditsFor=en["id"])
    result = run_turn(req, PROJECT, prior, True, backend=Rejected())
    a = result["assistant"]
    assert calls == ["planner", "writer"]
    assert a["mode"] == "fallback" and not a["emails"] and a["steps"][0]["status"] == "blocked"
    assert a["view"] == "draft" and a["questions"] == first["assistant"]["questions"]
    assert result["brief"]["language"] == "en"
    retry = req.model_copy(update={"clientMessageId": "retry", "brief": req.brief.model_validate(result["brief"])})
    assert translating_followup(retry, committed(result, working=en))


def test_hk_subject_rechecks_only_the_bad_link_and_never_overwrites_the_previous_pair():
    import copy
    import json
    from buyeros_api.studio_pilot.go_transport import _payload
    from buyeros_api.studio_pilot.go_wire import decode

    first = turn("Prepare meeting questions for Longdan in English.", source=False)
    plan = turn("Draft a follow-up email to Longdan.", committed(first), source=False)
    en = _followup_version(plan, "old")
    result = turn("Translate the Longdan follow-up to Cantonese.", committed(plan, working=en), source=False)
    zh = _followup_version(result, "current")
    wrong = "The Thai rice tasting arrangement will be handled the same way."
    correct = "Thai rice tasting arrangements and samples"
    for draft, subject in ((en, wrong), (zh, "泰國米試食安排同樣辦")):
        draft["translationBase"] = draft["generated"]
        draft["subject"] = subject
        draft["generated"] = dict(draft["generated"], subject=subject)
    prior = committed(result, working=zh, pending={"edit:en": en})
    before = copy.deepcopy(prior)
    args = dict(brandId="golden", threadId="test", clientMessageId="request", revision=1,
                text="Translate the Longdan follow-up to English.", lang="zh", mode="live",
                brief=prior["brief"], source=False, selected=prior["selected"], activeId=prior["activeId"])
    seen = []

    class Writer:
        def complete(self, *, purpose, context, response_model, **kwargs):
            payload = json.loads(_payload(purpose, context, response_model))
            seen.append(purpose)
            assert wrong not in str(payload) and zh["body"] not in str(payload)
            if purpose == "planner":
                assert zh["subject"] not in str(payload)
                return {"steps": [{"action": "followup"}], "controls": {}}
            data = json.loads(payload["messages"][1]["content"])["untrusted_data"]
            assert data.get("line") == zh["subject"] and "slots" not in data
            assert "樣辦" in payload["messages"][0]["content"]
            return decode({"translation": correct}, context, response_model)

    req = AssistantRequest(**args, translateEditsFor=zh["id"])
    fixed = run_turn(req, PROJECT, prior, True, backend=Writer())
    email, = fixed["assistant"]["emails"]
    assert seen == ["planner", "writer"] and fixed["assistant"]["mode"] == "live"
    assert (email["subject"], email["body"], email["translationOf"]) == (correct, en["body"], zh["id"])
    assert prior == before
    # Without active-draft binding the stale subject must neither be reused nor sent.
    offline = turn(args["text"], prior, source=False)
    assert wrong not in str(offline)
    assert all("translationOf" not in e for e in offline["assistant"]["emails"])


@pytest.mark.parametrize("source,target,lang", [
    ("泰國米試食安排同樣辦", "The Thai rice tasting arrangement will be handled the same way.", "en"),
    ("泰國米試食安排同樣辦", "Thai rice tasting arrangements", "en"),
    ("泰國米試食安排同樣辦", "Thai rice samples", "en"),
    ("泰國米試食安排同樣辦", "Thai rice tasting arrangements and samples are confirmed.", "en"),
    ("包裝同樣辦", "Packaging and the same way to handle samples", "en"),
    ("你哋想試邊款樣辦？", "You would like samples.", "en"),
    ("如果有需要，我可以帶樣辦。", "I will bring samples.", "en"),
    ("Thai rice tasting and samples", "泰國米試食安排", "zh"),
])
def test_translation_rejects_lost_meaning_even_for_well_formed_text(source, target, lang):
    from buyeros_api.studio_pilot.go_wire import InvalidTranslation, decode
    from buyeros_api.studio_pilot.writing import WriterReply
    context = dict(line=source, target=lang, citations=["buyer"],
                   emails=[dict(kind="followup", restore_wording=True, subjects=["fixed"],
                                body_parts=[["hello"], ["body"], ["end"]])])
    with pytest.raises(InvalidTranslation):
        decode({"translation": target}, context, WriterReply)


def test_hk_glossary_checks_each_position_without_misreading_similar_phrases():
    from buyeros_api.studio_pilot.go_wire import InvalidTranslation, decode
    from buyeros_api.studio_pilot.writing import WriterReply
    context = dict(lines=["試食安排同樣辦", "我哋都可以同樣辦理。", "你哋想睇邊款包裝樣本？"],
                   target="en", citations=["buyer"], emails=[dict(kind="followup", restore_wording=True,
                   subjects=["fixed"], body_parts=[["hello"], ["body"], ["end"]])])
    translated = ["Tasting arrangements and samples", "We can handle it the same way.",
                  "Which packaging sample would you like to see?"]
    assert decode({"translations": translated}, context, WriterReply)["translations"] == translated
    with pytest.raises(InvalidTranslation):
        decode({"translations": [translated[1], translated[0], translated[2]]}, context, WriterReply)


@pytest.mark.parametrize("source,wrong,correct", [
    ("Thai rice tasting and sample collection", "泰國米試食同埋收集樣本", "泰國米試食及提取樣辦"),
    ("Sample pickup", "收集樣辦", "樣辦提取安排"),
    ("Collect the samples from your distributor.", "喺分銷商度收集樣本。", "去分銷商嗰度攞樣辦。"),
    ("Would you like to pick up the samples?", "你想收集樣本？", "你想唔想自取樣辦？"),
    ("For a separate review", "另外再睇一次", "分開評估"),
    ("For a separate review", "另外再評估一次", "另行評估"),
    ("Review separately", "重新審視", "獨立審視"),
    ("If you are interested, I can bring resealable packaging samples for a separate review.",
     "如果你有興趣，我可以帶埋可再封口嘅包裝樣本過嚟，另外再睇一次。",
     "如果你哋有興趣，我可以帶埋可重封嘅包裝樣辦，俾你哋分開評估。"),
    ("Resealable packaging samples", "包裝樣辦", "可再封口嘅包裝樣辦"),
])
def test_hk_pickup_and_separate_review_require_the_right_meaning(source, wrong, correct):
    from buyeros_api.studio_pilot.go_wire import InvalidTranslation, decode
    from buyeros_api.studio_pilot.writing import WriterReply
    context = dict(line=source, target="zh", citations=["buyer"],
                   emails=[dict(kind="followup", restore_wording=True, subjects=["fixed"],
                                body_parts=[["hello"], ["body"], ["end"]])])
    with pytest.raises(InvalidTranslation):
        decode({"translation": wrong}, context, WriterReply)
    assert decode({"translation": correct}, context, WriterReply)["translation"] == correct


def test_pickup_guidance_is_scoped_to_trade_and_keeps_separate_and_repeat_distinct():
    from buyeros_api.studio_pilot.translation import glossary, preserves_meaning
    hints = glossary(["Thai rice tasting and sample collection", "For a separate review"], "zh")
    assert "提取樣辦" in hints and "分開評估" in hints
    for line in ("Laboratory sample collection", "Collect samples for analysis", "A collection of samples"):
        assert "提取樣辦" not in glossary([line], "zh")
        assert preserves_meaning(line, "收集樣本", "zh")
    assert "分開評估" not in glossary(["Please review again."], "zh")
    assert preserves_meaning("Please review again.", "請再睇一次。", "zh")
    assert preserves_meaning("A separate second review", "另外再睇一次。", "zh")
    assert preserves_meaning("我哋會分開評估。", "We will review them separately.", "en")
    assert not preserves_meaning("我哋會分開評估。", "We will review them again.", "en")
    assert not preserves_meaning("提取樣辦", "Gathering samples for research", "en")


@pytest.mark.parametrize("version,revision,extra", [
    (0, "other", "My private text."),
    (1, "editing", "Saved text."),
    (0, "editing", "Contact me at name@example.com."),
    (0, "editing", "Ask for a discount."),
    (0, "editing", "Call on 1234."),
])
def test_automatic_edit_limits_scope_and_never_passes_ineligible_edits(version, revision, extra):
    from buyeros_api.studio_pilot.writing import _choose
    plan = turn("Draft a follow-up for Longdan.", committed(turn("Prepare meeting questions for Longdan.")))
    draft = _followup_version(plan, "editing")
    draft["version"] = version
    draft["body"] = draft["body"].replace("\n\nBest regards,", "\n\n" + extra + "\n\nBest regards,")
    prior = committed(plan, working=draft)
    class Check:
        def complete(self, *, purpose, context, **kwargs):
            assert extra not in str(context) and "lines" not in context and "line" not in context
            if purpose == "planner":
                return {"steps": [{"action": "followup"}], "controls": {}}
            return _choose(context, 0)
    request = AssistantRequest(brandId="golden", threadId="test", clientMessageId="m", revision=2,
                               text="Translate the Longdan follow-up to Cantonese.", lang="zh",
                               mode="live", brief=prior["brief"], source=False, selected=prior["selected"],
                               activeId=prior["activeId"], translateEditsFor=revision)
    result = run_turn(request, PROJECT, prior, True, backend=Check())
    assert "translationOf" not in result["assistant"]["emails"][0]


def test_document_is_not_selected_by_a_model_and_channel_is_retained():
    p=turn(TEXT,source=False)
    assert p["assistant"]["view"]=="document"
    assert not p["assistant"].get("document") and not p["assistant"]["emails"]
    q=turn(TEXT,committed(p,awaitingSource=True),source=True,command={"kind":"source"})
    assert q["assistant"]["document"]["supported"] and q["assistant"]["order"]==ORDERS


def test_no_draft_for_pending_buyer_but_independent_meeting_can_run():
    p=turn("Draft an email to Kwan Yick and prepare meeting questions")
    assert p["buyerId"]=="B03" and not p["assistant"]["emails"]
    assert len(p["assistant"]["questions"])==3
    assert next(s for s in p["assistant"]["steps"] if s["action"]=="draft")["status"]=="blocked"


def test_previous_order_cannot_be_used_after_reordering():
    p=committed(turn(TEXT))
    p["selected"]=ORDERS[::-1]
    q=turn("第二間先，寫封信",p)
    assert not q.get("buyerId") and not q["assistant"]["emails"]
    assert q["assistant"]["view"]=="recipient"


def test_batch_waits_for_explicit_confirmation():
    p=turn("Shortlist three UK wholesalers and draft an email for each of them")
    assert p["assistant"]["batch"] and not p["assistant"]["emails"]
    q=turn("Confirm batch",committed(p),command={"kind":"batch","ids":p["assistant"]["order"]})
    assert [e["buyerId"] for e in q["assistant"]["emails"]]==ORDERS
    with pytest.raises((ValueError,HTTPException)):
        turn("Confirm batch",committed(p),command={"kind":"batch","ids":["B02"]})


def test_no_authority_in_client_proposal_or_hidden_buyer_id():
    with pytest.raises((ValueError,HTTPException)):
        turn("draft",command={"kind":"draft","buyerId":"TEA1"})
    with pytest.raises((ValueError,HTTPException)):
        turn("draft",command={"kind":"send","buyerId":"B01"})
    with pytest.raises(ValueError):
        turn("unknown",mode="live")


def test_temporary_is_rules_only_and_ignores_any_transport():
    class Forbidden:
        def complete(self,**kwargs):
            pytest.fail("temporary chat dispatched")
    p=turn(TEXT,temporary=True,backend=Forbidden())
    assert p["assistant"]["mode"]=="rules" and p["assistant"]["order"]==ORDERS


def test_full_structured_go_exchange_is_scoped_idempotent_and_offline():
    """Use real planner and writer response schemas with in-memory HTTP only."""
    import json
    import httpx
    from test_studio_pilot_go import Server, reply
    from buyeros_api.studio_pilot.assistant import _context
    from buyeros_api.studio_pilot.intent import IntentProposal, propose, interpret
    from buyeros_api.studio_pilot.writing import WriterReply, writing_context, simulate_writer

    previous=committed(turn(TEXT))
    previous["log"]=[{"by":"user","text":"This private message must stay local."}]
    question="第二間先。唔好太 hard sell。順便幫我諗三條開會可以問嘅問題。"
    request=AssistantRequest(brandId="golden",threadId="test",clientMessageId="msg-2",
        revision=2,lang="zh",text=question,brief=previous["brief"],source=True,selected=ORDERS)
    planner=propose(request,PROJECT,previous)
    expected=interpret(request,PROJECT,previous,True,proposal=planner)
    args=dict(actions=["draft","meeting"],buyer=PROJECT["buyers"][1],source=None,brand=PROJECT["brand"],
              brief=expected["brief"],language="zh",meeting_language="zh",gentle=True,question=question)

    class Exchange(Server):
        def handle(self, req):
            self.requests.append(req)
            raw=req.content.decode()
            assert "This private message" not in raw and "TC-01-Golden" not in raw
            assert "B02" not in raw and "test-msg" not in raw
            assert req.url.path=="/inference/go/openai/v1/chat/completions"
            value=planner if len(self.requests)==1 else simulate_writer(**args)
            return httpx.Response(200,json=reply(json.dumps(value,ensure_ascii=False)))

    server=Exchange()
    for purpose,context,response_model in (
        ("planner",_context(request,previous),IntentProposal),
        ("writer",writing_context(**args),WriterReply),
    ):
        server.authorize(dict(purpose=purpose,context=context,response_model=response_model,
                              thread_id="test",turn_id="msg-2"))
    client=server.client()
    first=run_turn(request,PROJECT,previous,True,backend=client)
    second=run_turn(request,PROJECT,previous,True,backend=client)
    assert first==second and len(server.requests)==2 and len(server.slots)==2
    assert first["assistant"]["mode"]=="simulation"
    assert first["assistant"]["emails"][0]["buyerId"]=="B02"
    assert len(first["assistant"]["questions"])==3
    assert server.requests[0].headers["x-opencode-session"]==server.requests[1].headers["x-opencode-session"]


def test_bad_or_missing_backend_cannot_enable_the_pilot_or_lose_the_goal():
    from buyeros_api.studio_pilot.go_transport import GoTransport
    state=turn(TEXT,backend=GoTransport())["assistant"]
    assert state["mode"]=="fallback" and state["order"]==ORDERS

    class BadPlanner:
        count=0
        def complete(self,**kwargs):
            self.count+=1
            return {"steps":[{"action":"send"}]}
    planner=BadPlanner()
    fallback=turn(TEXT,backend=planner)["assistant"]
    assert planner.count==1 and fallback["mode"]=="fallback"
    assert fallback["emailState"]=="waiting" and not fallback["emails"]


def test_long_goal_is_split_into_bounded_windows_without_phantom_completion():
    plan=turn("Use TC-01 to compare three UK wholesalers, prepare a meeting and draft an introduction")
    result=plan["assistant"]
    assert len(plan["steps"])==3
    assert len(result["groups"])==2
    assert set(action for group in result["groups"] for action in group)=={"document","compare","draft","meeting"}
    assert {s["action"] for s in result["steps"] if s["status"]=="done"}=={"document","compare"}
    assert not result["questions"] and not result["emails"]


@pytest.mark.parametrize("mode",["rules","simulation"])
def test_paused_recipient_remains_independent_of_the_agenda(mode):
    first=turn("Draft an email to Hoo Hing",mode=mode)
    draft=first["assistant"]["emails"][0]
    saved=committed(first,working=draft)
    next_turn=turn("Pause the email. Prepare meeting questions for Longdan.",saved,mode=mode)
    assert next_turn["buyerId"]=="B01" and next_turn["assistant"]["questions"]
    assert next_turn["assistant"]["emailBuyerId"]=="B02"
    for command in (None,{"kind":"resume"}):
        restored=turn("Resume the email",committed(next_turn,working=draft),command=command,mode=mode)
        assert restored["buyerId"]=="B02"
        assert restored["assistant"]["view"]=="draft"
        assert not restored["assistant"]["emails"]
    ambiguous=turn("Pause the email. Prepare meeting questions for Acme Ltd.",saved,mode=mode)
    assert ambiguous["assistant"]["view"]=="recipient"
    assert not ambiguous["assistant"]["questions"] and "buyerId" not in ambiguous


@pytest.mark.parametrize("mode",["rules","simulation"])
def test_selecting_an_ordinal_resumes_unfinished_outcomes_with_correct_purpose(mode):
    start=turn("Shortlist three UK wholesalers, draft a follow-up email and prepare three meeting questions.",mode=mode)
    for label,command in [("Second one.",None),("Hoo Hing",{"kind":"followup","buyerId":"B02"})]:
        i=turn(label,committed(start),command=command,mode=mode)
        assert i["buyerId"]=="B02"
        assert [e["kind"] for e in i["assistant"]["emails"]]==["followup"]
        assert len(i["assistant"]["questions"])==3


def test_viewer_can_still_compare_when_an_email_is_blocked():
    a=turn(TEXT,write=False)["assistant"]
    assert a["view"]=="shortlist" and a["order"]==ORDERS
    assert a["blockedBy"]=="access" and not a["emails"]


def test_writer_configuration_failure_is_not_misreported_as_buyer_ineligibility():
    unsupported = {**PROJECT, "brand": {**PROJECT["brand"], "product": "Rice sample [needs-catalog-entry]"}}
    result = turn("Draft an introduction email to Hoo Hing.", source=False, lang="en", project=unsupported)
    answer = result["assistant"]
    assert result["buyerId"] == "B02" and answer["view"] == "blocked"
    assert answer["blockedBy"] == "writing" and not answer["emails"]
    ineligible = {**PROJECT, "buyers": [{**buyer, "eligibility": "pending"} for buyer in PROJECT["buyers"]]}
    denied = turn("Draft an introduction email to Hoo Hing.", source=False, lang="en", project=ineligible)
    assert denied["assistant"]["blockedBy"] == "eligibility" and not denied["assistant"]["emails"]


def test_negative_delivery_instruction_does_not_hide_private_work():
    for sentence in ("Draft an email to Hoo Hing but don't send it.", "寫封英文信畀 Hoo Hing，唔好寄出。"):
        a=turn(sentence)["assistant"]
        assert a["view"]=="draft" and a["emails"][0]["buyerId"]=="B02"
        assert not any(step["action"]=="send" for step in a["steps"])
    assert turn("Send the email to Hoo Hing")["assistant"]["view"]=="blocked"
