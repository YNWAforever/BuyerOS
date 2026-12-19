from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import HTTPException
from buyeros_api.studio_pilot.domain import projects_for, read_view, validate_change, may_write

writer = SimpleNamespace(id="sam", role="operator", policy={})
viewer = SimpleNamespace(id="alex", role="viewer", policy={})


def fixture():
    brand = projects_for(writer)[0]["brand"]
    brief = dict(product="Thai rice", market="UK", channel="w", count=3,
                 email=True, language="en", revision=1)
    thread = dict(id="thread-1", title="Options", stage="shortlist", log=[dict(by="user",text="3 UK buyers")],
                  compose="", brief=brief, previous=[], selected=["B01","B02","B10"], source=True)
    return dict(version=1, current="golden", lang="en", rooms=[
        dict(brand=brand, enabled=True, memories=[], threads=[thread], manual=[], drafts=[],
             saved=[], active="thread-1")])


def working(data, buyer="B01"):
    t = data["rooms"][0]["threads"][0]
    t.update(stage="draft", activeId=buyer, working=dict(
        kind="intro", id="d1", buyerId=buyer, brandId="golden", subject="Hi", body="A private edit",
        version=0, brief=t["brief"], date="2026-12-12", brandName="Golden Resources", buyerVersion=1,
        sourceVersion=1))
    return data


def test_role_and_membership():
    a = fixture()
    assert not may_write(viewer) and may_write(writer)
    assert validate_change(viewer, None, a)["current"] == "golden"
    a["rooms"][0]["saved"].append(dict(threadId="thread-1",ids=["B01"],brief=a["rooms"][0]["threads"][0]["brief"]))
    with pytest.raises(HTTPException):
        validate_change(viewer, None, a)
    with pytest.raises(HTTPException):
        validate_change(viewer, None, working(fixture()))
    with pytest.raises(HTTPException):
        validate_change(SimpleNamespace(role="operator",policy={"deniedBrands":["golden"]}),None,fixture())


def test_draft_gate_and_immutable_version():
    eligible = validate_change(writer, None, working(fixture()))
    assert eligible["current"] == "golden"
    for buyer in ("B03", "B04", "B05", "TEA1", "unknown"):
        with pytest.raises(HTTPException):
            validate_change(writer, None, working(fixture(),buyer))
    bad = working(fixture())
    bad["rooms"][0]["threads"][0]["working"]["brandId"]="harbour"
    with pytest.raises(HTTPException):
        validate_change(writer,None,bad)
    changed=deepcopy(eligible)
    changed["rooms"][0]["threads"][0]["working"]["body"]="New text"
    with pytest.raises(HTTPException):
        validate_change(viewer,eligible,changed)
    saved = deepcopy(eligible)
    room=saved["rooms"][0]
    room["drafts"]=[{**room["threads"][0]["working"],"version":1,"threadId":"thread-1"}]
    committed=validate_change(writer,eligible,saved)
    altered=deepcopy(committed)
    altered["rooms"][0]["drafts"][0]["subject"]="Changed after saving"
    with pytest.raises(HTTPException):
        validate_change(writer,committed,altered)


def test_revocation_hides_the_entire_dependent_result_and_rejects_replay():
    a=validate_change(writer,None,working(fixture()))
    for policy in ({"sourceRevoked":True}, {"revokedBuyers":["B01"]}, {"deniedBrands":["golden"]}):
        restricted=SimpleNamespace(id="sam",role="operator",policy=policy)
        view=read_view(restricted,a)
        assert "A private edit" not in str(view)
        assert "Options" not in str(view)
        with pytest.raises(HTTPException):
            validate_change(restricted,a,a)
    assert "A private edit" in str(read_view(writer,a))


def test_buyer_brief_lines_keep_their_own_buyer_dependency_after_switching():
    data = fixture()
    thread = data["rooms"][0]["threads"][0]
    thread.update(stage="report", selected=[], activeId="B02")
    thread["log"].extend([
        dict(by="assistant", text="Buyer status", buyerId="B01", buyerBrief=dict(mode="status", version=1)),
        dict(by="user", text="And the other buyer?"),
        dict(by="assistant", text="Other status", buyerId="B02", buyerBrief=dict(mode="history", version=1)),
    ])
    archive = validate_change(writer, None, data)
    visible = read_view(writer, archive)["rooms"][0]["threads"][0]
    assert visible["log"][-1]["buyerBrief"] == {"mode": "history", "version": 1}
    revoked = SimpleNamespace(id="sam", role="operator", policy={"revokedBuyers": ["B01"]})
    assert not read_view(revoked, archive)["rooms"][0]["threads"]
    for invalid in [dict(mode="send"), dict(mode="history", version=0), dict(mode="why", note="private")]:
        thread["log"][-1]["buyerBrief"] = invalid
        with pytest.raises(HTTPException):
            validate_change(writer, None, data)


def test_proposal_briefs_are_private_immutable_buyer_records():
    data = fixture()
    brief = dict(id="pb-one", brandId="golden", buyerId="B01", buyerVersion=1, title="Proposal brief",
                 summary="Internal summary", scope="Confirmed scope", assumptions="Scope boundary",
                 openQuestions="Which outcome matters most?", nextStep="Confirm scope", approvedReferences="",
                 createdBy="sam", date="2026-12-19T00:00:00Z", version=1)
    data["rooms"][0]["proposalBriefs"] = [brief]
    saved = validate_change(writer, None, data)
    assert read_view(writer, saved)["rooms"][0]["proposalBriefs"][0]["id"] == "pb-one"
    revoked = SimpleNamespace(id="sam", role="operator", policy={"revokedBuyers": ["B01"]})
    assert "proposalBriefs" not in read_view(revoked, saved)["rooms"][0] or not read_view(revoked, saved)["rooms"][0]["proposalBriefs"]
    changed = deepcopy(saved)
    changed["rooms"][0]["proposalBriefs"][0]["scope"] = "Edited after saving"
    with pytest.raises(HTTPException):
        validate_change(writer, saved, changed)
    invalid = deepcopy(data)
    invalid["rooms"][0]["proposalBriefs"][0]["buyerVersion"] = 2
    with pytest.raises(HTTPException):
        validate_change(writer, None, invalid)


def test_private_memory_requires_typed_values():
    a=fixture()
    a["personal"]=[{"id":"1","text":"Offer a 10% discount","date":"2026-12-12","scope":"workspace"}]
    with pytest.raises(HTTPException):
        validate_change(writer,None,a)
    a["personal"][0].update(text="Prioritize wholesalers",channel="w")
    with pytest.raises(HTTPException):
        validate_change(writer,None,a)


def test_revoke_then_restore_does_not_duplicate_hidden_versions():
    initial=working(fixture())
    room=initial["rooms"][0]
    room["drafts"]=[dict(room["threads"][0]["working"],version=1,threadId="thread-1")]
    old=validate_change(writer,None,initial)
    blocked=SimpleNamespace(id="sam",role="operator",policy={"sourceRevoked":True})
    view=read_view(blocked,old)
    visible=view["rooms"][0]
    assert not visible["drafts"]
    assert visible["versionFloor"]=={"B01":1}
    t=deepcopy(room["threads"][0])
    t["id"]="other"
    t["source"]=False
    t["working"].pop("sourceVersion")
    t["working"]["id"]="other-copy"
    visible["threads"]=[t]
    visible["drafts"]=[dict(t["working"],version=1,threadId="other")]
    with pytest.raises(HTTPException):
        validate_change(blocked,old,view)
    visible["drafts"][0]["version"]=2
    combined=validate_change(blocked,old,view)
    restored=read_view(writer,combined)
    assert sorted(d["version"] for d in restored["rooms"][0]["drafts"])==[1,2]
    validate_change(writer,combined,restored)
