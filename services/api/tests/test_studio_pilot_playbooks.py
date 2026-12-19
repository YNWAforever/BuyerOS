"""Phase 15A: versioned brand playbooks and explicit opportunity pinning."""
from copy import deepcopy
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from buyeros_api.studio_pilot.assistant import AssistantRequest, run_turn
from buyeros_api.studio_pilot.domain import validate_change
from buyeros_api.studio_pilot.insights import brand_insights
from buyeros_api.studio_pilot.opportunities import opportunity_plan
from buyeros_api.studio_pilot.playbooks import (
    default_cadence, default_gap_actions, default_gap_questions, default_stages,
    default_templates, default_stage_gaps,
)
from buyeros_api.studio_pilot.replies import analyse
from test_studio_pilot_assistant import BASE, PROJECT, committed, turn
from test_studio_pilot_domain import fixture, viewer, writer
from test_studio_pilot_opportunities import deal, update


def playbook_config(base="wholesale", version=1, **overrides):
    visible = list(overrides.pop("visibleStages", default_stages(base)))
    data = {
        "base": base,
        "name": f"Golden playbook v{version}",
        "version": version,
        "visibleStages": visible,
        "stageLabels": {stage: {"en": f"Label {stage}", "zh": f"階段 {stage}"} for stage in visible},
        "stageGaps": {stage: default_stage_gaps(base, stage) for stage in visible},
        "gapQuestions": default_gap_questions(base),
        "gapActions": default_gap_actions(base),
        "cadence": default_cadence(base),
        "templates": default_templates(),
        "summary": "A bounded brand playbook.",
        "publishedBy": "forged-client",
        "publishedAt": "forged-time",
    }
    data.update(overrides)
    return data


def publish_payload(old, config, *, version=None, base=None):
    payload = deepcopy(old)
    room = payload["rooms"][0]
    candidate = deepcopy(config)
    if version is not None:
        candidate["version"] = version
    if base is not None:
        candidate["base"] = base
        room["brand"]["playbook"] = base
    room["brand"]["playbookConfig"] = candidate
    room.setdefault("playbookHistory", []).append(candidate)
    return payload


def test_publish_is_owner_only_and_server_stamps_publisher_and_time():
    initial = fixture()
    stored = validate_change(writer, None, initial)
    config = playbook_config()
    payload = deepcopy(stored)
    payload["rooms"][0]["brand"]["playbookConfig"] = config
    payload["rooms"][0]["playbookHistory"] = [config]

    editor = SimpleNamespace(id="ed", role="operator", policy={}, workspace_id="ws-1", workspace_role="editor")
    with pytest.raises(HTTPException) as denied:
        validate_change(editor, stored, payload)
    assert denied.value.status_code == 403
    assert denied.value.detail == "playbook_owner"

    published = validate_change(writer, stored, payload)
    room = published["rooms"][0]
    entry = room["brand"]["playbookConfig"]
    assert entry == room["playbookHistory"][0]
    assert entry["publishedBy"] == "sam"
    assert entry["publishedAt"] != "forged-client" and entry["publishedAt"].endswith("Z")
    # Published versions are complete immutable snapshots, not sparse patches.
    assert set(entry["templates"]) == {"followup", "objection"}
    assert entry["stageGaps"]["identified"] == ["needs", "approver"]
    assert [step["step"] for step in entry["cadence"]] == [1, 2, 3, 4]

    rewritten = deepcopy(published)
    rewritten["rooms"][0]["playbookHistory"][0]["name"] = "Rewritten"
    with pytest.raises(HTTPException) as error:
        validate_change(writer, published, rewritten)
    assert error.value.status_code == 403

    second = publish_payload(published, playbook_config(version=2, name="Second"))
    with pytest.raises(HTTPException) as error:
        validate_change(viewer, published, second)
    assert error.value.status_code == 403


@pytest.mark.parametrize("mutate,reason", [
    (lambda c: c.update(visibleStages=["identified", "won"]), "playbook_stages_required"),
    (lambda c: c.update(visibleStages=["won", "identified", "lost"]), "playbook_stages_order"),
    (lambda c: c.update(cadence=c["cadence"][:3]), "invalid_archive"),
    (lambda c: c["cadence"][1].update(afterDays=0), "playbook_cadence"),
    (lambda c: c["cadence"][1].update(step=3), "playbook_cadence"),
    (lambda c: c["templates"]["followup"]["subject"].update(en="Hello {buyer}"), "playbook_template"),
    (lambda c: c["templates"]["objection"]["opening"].update(zh="多謝 {"), "playbook_template"),
    (lambda c: c["stageGaps"].update(identified=["unknown"]), "invalid_archive"),
])
def test_invalid_playbook_shapes_fail_closed(mutate, reason):
    config = playbook_config()
    mutate(config)
    payload = fixture()
    payload["rooms"][0]["brand"]["playbookConfig"] = config
    payload["rooms"][0]["playbookHistory"] = [config]
    with pytest.raises(HTTPException) as error:
        validate_change(writer, None, payload)
    assert reason == "invalid_archive" or error.value.status_code in {403, 422}


def test_service_gaps_cannot_smuggle_wholesale_qualification_fields():
    config = playbook_config(base="services")
    config["stageGaps"]["identified"] = ["format"]
    payload = fixture()
    payload["rooms"][0]["brand"]["playbook"] = "services"
    payload["rooms"][0]["brand"]["playbookConfig"] = config
    payload["rooms"][0]["playbookHistory"] = [config]
    with pytest.raises(HTTPException):
        validate_change(writer, None, payload)


def test_publish_rollback_pins_opportunities_and_requires_explicit_migration():
    initial = fixture()
    legacy = deal("legacy", "Legacy rice")
    initial["rooms"][0]["opportunities"] = [legacy]
    stored = validate_change(writer, None, initial)

    v1 = playbook_config(version=1)
    after_v1 = validate_change(writer, stored, publish_payload(stored, v1, version=1))
    assert [entry["version"] for entry in after_v1["rooms"][0]["playbookHistory"]] == [1]

    # New opportunities pin v1; the legacy opportunity stays built-in until explicit migration.
    with_v1_deal = deepcopy(after_v1)
    first = deal("first", "First rice")
    first["playbookVersion"] = 1
    with_v1_deal["rooms"][0]["opportunities"].append(first)
    after_v1_deals = validate_change(writer, after_v1, with_v1_deal)
    after_v1_room = after_v1_deals["rooms"][0]
    assert "playbookVersion" not in after_v1_room["opportunities"][0]
    assert after_v1_room["opportunities"][1]["playbookVersion"] == 1

    # A new opportunity created while v1 is active must pin v1.
    unversioned = deepcopy(after_v1_deals)
    unpinned = deal("unpinned", "Unpinned rice")
    unpinned.pop("playbookVersion", None)
    unversioned["rooms"][0]["opportunities"].append(unpinned)
    with pytest.raises(HTTPException) as error:
        validate_change(writer, after_v1_deals, unversioned)
    assert error.value.status_code == 403

    # Publishing v2 leaves existing pins untouched.
    v2 = playbook_config(version=2, name="Golden v2")
    after_v2 = validate_change(writer, after_v1_deals, publish_payload(after_v1_deals, v2, version=2))
    versions = [entry["version"] for entry in after_v2["rooms"][0]["playbookHistory"]]
    assert versions == [1, 2]
    assert after_v2["rooms"][0]["opportunities"][1]["playbookVersion"] == 1
    assert after_v2["rooms"][0]["brand"]["playbookConfig"]["version"] == 2
    assert after_v2["rooms"][0]["playbookHistory"][0] == after_v1["rooms"][0]["playbookHistory"][0]

    # Rollback changes only the active selection and preserves every published version.
    rollback = deepcopy(after_v2)
    rollback["rooms"][0]["brand"]["playbookConfig"] = rollback["rooms"][0]["playbookHistory"][0]
    after_rollback = validate_change(writer, after_v2, rollback)
    assert after_rollback["rooms"][0]["brand"]["playbookConfig"]["version"] == 1
    assert after_rollback["rooms"][0]["playbookHistory"] == after_v2["rooms"][0]["playbookHistory"]

    # Publishing after rollback advances from the full history, never reusing v2.
    v3 = playbook_config(version=3, name="Golden v3")
    after_v3 = validate_change(writer, after_rollback, publish_payload(after_rollback, v3, version=3))
    assert [entry["version"] for entry in after_v3["rooms"][0]["playbookHistory"]] == [1, 2, 3]
    reused = deepcopy(after_rollback)
    duplicate = playbook_config(version=2, name="Reused version")
    reused["rooms"][0]["brand"]["playbookConfig"] = duplicate
    reused["rooms"][0]["playbookHistory"].append(duplicate)
    with pytest.raises(HTTPException):
        validate_change(writer, after_rollback, reused)

    # Explicit migration targets the active version and never rewrites history.
    migrated = deepcopy(after_v3)
    migrated_first = migrated["rooms"][0]["opportunities"][1]
    migrated_first["playbookVersion"] = 3
    saved = validate_change(writer, after_v3, migrated)
    assert saved["rooms"][0]["opportunities"][1]["playbookVersion"] == 3
    assert saved["rooms"][0]["opportunities"][1]["events"] == after_v3["rooms"][0]["opportunities"][1]["events"]

    # The legacy opportunity can also be explicitly migrated.
    legacy_migrated = deepcopy(saved)
    legacy_migrated["rooms"][0]["opportunities"][0]["playbookVersion"] = 3
    saved_legacy = validate_change(writer, saved, legacy_migrated)
    assert saved_legacy["rooms"][0]["opportunities"][0]["playbookVersion"] == 3

    # Migration cannot be bundled with a new timeline event.
    bundled = deepcopy(after_v3)
    bundled_first = bundled["rooms"][0]["opportunities"][1]
    bundled_first["playbookVersion"] = 3
    bundled_first["events"].append(update("extra", stage="contacted"))
    with pytest.raises(HTTPException):
        validate_change(writer, after_v3, bundled)

    # Stale target (not active) is rejected.
    wrong_target = deepcopy(after_v3)
    wrong_target["rooms"][0]["opportunities"][1]["playbookVersion"] = 2
    with pytest.raises(HTTPException):
        validate_change(writer, after_v3, wrong_target)


def test_history_cannot_be_removed_or_rewritten_and_base_changes_need_publication():
    stored = validate_change(writer, None, fixture())
    v1 = playbook_config()
    after_v1 = validate_change(writer, stored, publish_payload(stored, v1, version=1))
    deleted = deepcopy(after_v1)
    deleted["rooms"][0]["playbookHistory"] = []
    deleted["rooms"][0]["brand"].pop("playbookConfig", None)
    with pytest.raises(HTTPException):
        validate_change(writer, after_v1, deleted)

    base_change = deepcopy(after_v1)
    base_change["rooms"][0]["brand"]["playbook"] = "services"
    with pytest.raises(HTTPException):
        validate_change(writer, after_v1, base_change)

    missing_active = deepcopy(after_v1)
    missing_active["rooms"][0]["brand"].pop("playbookConfig", None)
    with pytest.raises(HTTPException):
        validate_change(writer, after_v1, missing_active)

    sparse_history = deepcopy(after_v1)
    sparse_history["rooms"][0]["brand"].pop("playbookConfig", None)
    sparse_history["rooms"][0]["playbookHistory"] = [playbook_config(version=1)]
    sparse_history["rooms"][0]["playbookHistory"][0]["name"] = "Rewritten history entry"
    sparse_history["rooms"][0]["brand"]["playbookConfig"] = sparse_history["rooms"][0]["playbookHistory"][0]
    with pytest.raises(HTTPException):
        validate_change(writer, after_v1, sparse_history)


def test_imported_snapshot_preserves_publishers_active_version_and_pins():
    stored = validate_change(writer, None, fixture())
    v1 = playbook_config()
    after_v1 = validate_change(writer, stored, publish_payload(stored, v1, version=1))
    v2 = playbook_config(version=2, name="Imported v2")
    after_v2 = validate_change(writer, after_v1, publish_payload(after_v1, v2, version=2))
    with_deal = deepcopy(after_v2)
    with_deal["rooms"][0]["opportunities"] = [{**deal("pinned", "Pinned"), "playbookVersion": 2}]
    after_deal = validate_change(writer, after_v2, with_deal)
    payload = deepcopy(after_deal)
    payload["rooms"][0]["brand"]["playbookConfig"] = payload["rooms"][0]["playbookHistory"][0]
    rolled = validate_change(writer, after_deal, payload)

    # A fresh workspace import may bring the complete published history with original metadata.
    imported = validate_change(SimpleNamespace(id="importer", role="operator", policy={}), None,
                               deepcopy(rolled), importing=True)
    room = imported["rooms"][0]
    assert [entry["version"] for entry in room["playbookHistory"]] == [1, 2]
    assert room["brand"]["playbookConfig"]["version"] == 1
    assert room["playbookHistory"][1]["publishedBy"] == "sam"
    assert room["playbookHistory"][1]["publishedAt"] == after_v2["rooms"][0]["playbookHistory"][1]["publishedAt"]
    assert room["opportunities"][0]["playbookVersion"] == 2


def workspace_actors():
    owner = SimpleNamespace(id="owner", name="Owner", role="operator", policy={},
                            workspace_id="ws-1", workspace_role="owner")
    editor = SimpleNamespace(id="editor", name="Editor", role="operator", policy={},
                             workspace_id="ws-1", workspace_role="editor")
    other = SimpleNamespace(id="other", name="Other Editor", role="operator", policy={},
                            workspace_id="ws-1", workspace_role="editor")
    return owner, editor, other


def proposal_payload(old, config, *, proposal_id="proposal-1", base_version=1, note="Tighten qualification"):
    payload = deepcopy(old)
    payload["rooms"][0]["playbookProposal"] = {
        "id": proposal_id, "baseVersion": base_version, "config": config,
        "authorId": "forged", "authorName": "Forged", "createdAt": "forged",
        "note": note,
    }
    return payload


def test_proposal_submission_author_is_stamped_and_only_owner_can_approve_or_reject():
    owner, editor, other = workspace_actors()
    stored = validate_change(owner, None, fixture())
    v1 = playbook_config(version=1)
    after_v1 = validate_change(owner, stored, publish_payload(stored, v1, version=1))
    proposed = playbook_config(version=2, name="Proposed v2")
    proposed["stageGaps"]["identified"] = ["scope"]
    payload = proposal_payload(after_v1, proposed)
    submitted = validate_change(editor, after_v1, payload)
    room = submitted["rooms"][0]
    proposal = room["playbookProposal"]
    assert proposal["authorId"] == "editor" and proposal["authorName"] == "Editor"
    assert proposal["createdAt"] != "forged" and proposal["createdAt"].endswith("Z")
    assert proposal["config"]["version"] == 2
    assert room["playbookHistory"] == after_v1["rooms"][0]["playbookHistory"]
    assert "playbookConfig" in room["brand"] and room["brand"]["playbookConfig"]["version"] == 1

    # Another editor cannot replace the first editor's proposal.
    replace = proposal_payload(submitted, playbook_config(version=2, name="Hijacked"),
                               proposal_id="proposal-1")
    with pytest.raises(HTTPException) as denied:
        validate_change(other, submitted, replace)
    assert denied.value.detail == "playbook_proposal_access"

    # Editors cannot publish the proposal themselves.
    approve = deepcopy(submitted)
    approve_room = approve["rooms"][0]
    pending = approve_room.pop("playbookProposal")
    candidate = deepcopy(pending["config"])
    approve_room["brand"]["playbookConfig"] = candidate
    approve_room["playbookHistory"].append(candidate)
    with pytest.raises(HTTPException) as denied:
        validate_change(editor, submitted, approve)
    assert denied.value.detail == "playbook_owner"

    # Owner rejection removes the proposal and leaves history untouched.
    rejected = deepcopy(submitted)
    rejected["rooms"][0].pop("playbookProposal")
    after_reject = validate_change(owner, submitted, rejected)
    assert "playbookProposal" not in after_reject["rooms"][0]
    assert after_reject["rooms"][0]["playbookHistory"] == after_v1["rooms"][0]["playbookHistory"]

    # Owner approval publishes the proposal as the next stamped version.
    owner_approval = deepcopy(submitted)
    owner_room = owner_approval["rooms"][0]
    pending = owner_room.pop("playbookProposal")
    candidate = deepcopy(pending["config"])
    owner_room["brand"]["playbookConfig"] = candidate
    owner_room["playbookHistory"].append(candidate)
    approved = validate_change(owner, submitted, owner_approval)["rooms"][0]
    assert [entry["version"] for entry in approved["playbookHistory"]] == [1, 2]
    assert approved["brand"]["playbookConfig"]["publishedBy"] == "owner"
    assert approved["brand"]["playbookConfig"]["name"] == "Proposed v2"
    assert approved["brand"]["playbookConfig"]["stageGaps"]["identified"] == ["scope"]
    assert "playbookProposal" not in approved


def test_stale_proposal_cannot_be_approved_after_active_version_changes():
    owner, editor, _ = workspace_actors()
    stored = validate_change(owner, None, fixture())
    v1 = playbook_config(version=1)
    after_v1 = validate_change(owner, stored, publish_payload(stored, v1, version=1))
    v2 = playbook_config(version=2, name="Active v2")
    after_v2 = validate_change(owner, after_v1, publish_payload(after_v1, v2, version=2))
    rolled_back = deepcopy(after_v2)
    rolled_back["rooms"][0]["brand"]["playbookConfig"] = rolled_back["rooms"][0]["playbookHistory"][0]
    after_rollback = validate_change(owner, after_v2, rolled_back)
    proposed = playbook_config(version=3, name="Proposed v3")
    submitted = validate_change(editor, after_rollback, proposal_payload(after_rollback, proposed,
                                                                          base_version=1, proposal_id="p3"))
    # Switching active to v2 while the proposal is pending makes the proposal stale.
    switched = deepcopy(submitted)
    switched["rooms"][0]["brand"]["playbookConfig"] = switched["rooms"][0]["playbookHistory"][1]
    stale = validate_change(owner, submitted, switched)
    approval = deepcopy(stale)
    room = approval["rooms"][0]
    pending = room.pop("playbookProposal")
    candidate = deepcopy(pending["config"])
    room["brand"]["playbookConfig"] = candidate
    room["playbookHistory"].append(candidate)
    with pytest.raises(HTTPException) as denied:
        validate_change(owner, stale, approval)
    assert denied.value.detail == "playbook_proposal_stale"


def test_workspace_playbook_library_validates_creator_delete_and_duplicate_names():
    owner, editor, other = workspace_actors()
    stored = validate_change(owner, None, fixture())
    v1 = playbook_config(version=1)
    after_v1 = validate_change(owner, stored, publish_payload(stored, v1, version=1))
    config = playbook_config(base="agency", name="Agency template")
    template = {
        "id": "template-1", "name": "Agency starter", "summary": config["summary"],
        "base": config["base"], "visibleStages": config["visibleStages"],
        "stageLabels": config["stageLabels"], "stageGaps": config["stageGaps"],
        "gapQuestions": config["gapQuestions"], "gapActions": config["gapActions"],
        "cadence": config["cadence"], "templates": config["templates"],
        "createdBy": "forged", "createdAt": "forged",
    }
    payload = deepcopy(after_v1)
    payload["playbookLibrary"] = [template]
    saved = validate_change(editor, after_v1, payload)
    library = saved["playbookLibrary"]
    assert len(library) == 1 and library[0]["createdBy"] == "editor"
    assert library[0]["createdAt"] != "forged"
    assert library[0]["name"] == "Agency starter"

    # Existing library snapshots are immutable.
    rewritten = deepcopy(saved)
    rewritten["playbookLibrary"][0]["summary"] = "Changed in place"
    with pytest.raises(HTTPException):
        validate_change(editor, saved, rewritten)

    # A duplicate template name is rejected.
    duplicate = deepcopy(saved)
    duplicate["playbookLibrary"].append({**template, "id": "template-2", "createdBy": "editor", "createdAt": "x"})
    with pytest.raises(HTTPException):
        validate_change(editor, saved, duplicate)

    # A different editor cannot delete someone else's template; its creator or an owner can.
    deleted = deepcopy(saved)
    deleted["playbookLibrary"] = []
    with pytest.raises(HTTPException) as denied:
        validate_change(other, saved, deleted)
    assert denied.value.detail == "playbook_library_access"
    assert validate_change(editor, saved, deleted)["playbookLibrary"] == []
    assert validate_change(owner, saved, deleted)["playbookLibrary"] == []

    imported = validate_change(SimpleNamespace(id="importer", role="operator", policy={}), None,
                               deepcopy(saved), importing=True)
    assert imported["playbookLibrary"][0]["createdBy"] == "editor"
    assert imported["playbookLibrary"][0]["createdAt"] == library[0]["createdAt"]


def test_new_starter_packs_publish_without_wholesale_leakage_and_feed_backend_replies():
    for base in ("agency", "saas"):
        config = playbook_config(base=base, name=f"{base.title()} pack")
        payload = fixture()
        payload["rooms"][0]["brand"]["playbook"] = base
        payload["rooms"][0]["brand"]["playbookConfig"] = config
        payload["rooms"][0]["playbookHistory"] = [config]
        saved = validate_change(writer, None, payload)
        assert saved["rooms"][0]["brand"]["playbookConfig"]["base"] == base
        assert len(default_cadence(base)) == 4
        copy = " ".join(
            [item["goal"]["en"] + " " + item["question"]["en"] for item in default_cadence(base)]
            + [value["en"] for value in default_gap_questions(base).values()]
            + [value["en"] for value in default_gap_actions(base).values()]
        ).lower()
        assert "pack size" not in copy and "sample tasting" not in copy and "order volume" not in copy
    assert "interest" in analyse("We are interested in the scope and timeline.", "agency")["signals"]
    assert "timeline" in analyse("We are interested in the scope and timeline.", "saas")["signals"]


def test_playbook_impact_is_aggregated_by_pinned_version_with_minimum_sample_gate():
    v1 = playbook_config(version=1, name="Impact v1")
    v2 = playbook_config(version=2, name="Impact v2")
    room = {
        "brand": {**PROJECT["brand"], "playbook": "wholesale", "playbookConfig": v1,
                  "playbookHistory": [v1, v2]},
        "playbookHistory": [v1, v2],
        "opportunities": [
            {**deal("a", "A"), "playbookVersion": 1},
            {**deal("b", "B"), "playbookVersion": 1},
            {**deal("c", "C"), "playbookVersion": 1},
            {**deal("d", "D"), "playbookVersion": 2},
            {**deal("e", "E")},
        ],
        "followups": [
            {"id": "f1", "dealId": "a", "eventId": "one", "dueDate": "2026-12-16",
             "status": "done", "date": "2026-12-16T00:00:00Z", "result": "replied"},
            {"id": "f2", "dealId": "b", "eventId": "one", "dueDate": "2026-12-16",
             "status": "done", "date": "2026-12-16T00:00:00Z", "result": "no_response"},
            {"id": "f3", "dealId": "c", "eventId": "one", "dueDate": "2026-12-16",
             "status": "done", "date": "2026-12-16T00:00:00Z", "result": "sent"},
            {"id": "f4", "dealId": "d", "eventId": "one", "dueDate": "2026-12-16",
             "status": "done", "date": "2026-12-16T00:00:00Z", "result": "won"},
        ],
    }
    impact = brand_insights(room, room["brand"], 1)["playbookImpact"]
    assert impact["associationOnly"] is True and impact["minimumSample"] == 3
    by_version = {item["version"]: item for item in impact["versions"]}
    assert by_version[1]["active"] is True and by_version[1]["eligible"] is True
    assert by_version[1]["opportunities"] == 3 and by_version[1]["outreach"] == 3
    assert by_version[1]["responses"] == 1 and by_version[1]["replyRate"] == 33
    assert by_version[2]["opportunities"] == 1 and by_version[2]["eligible"] is False
    assert by_version[2]["won"] == 1
    assert None in by_version and by_version[None]["opportunities"] == 1
    assert "Longdan" not in str(impact) and "Buyer" not in str(impact)


def test_batch_explicit_migration_updates_only_the_pin_for_multiple_opportunities():
    owner, _, _ = workspace_actors()
    stored = validate_change(owner, None, fixture())
    v1 = playbook_config(version=1)
    after_v1 = validate_change(owner, stored, publish_payload(stored, v1, version=1))
    with_deals = deepcopy(after_v1)
    deals = with_deals["rooms"][0].setdefault("opportunities", [])
    deals.extend([{**deal("m1", "M1"), "playbookVersion": 1},
                  {**deal("m2", "M2"), "playbookVersion": 1}])
    after_deals = validate_change(owner, after_v1, with_deals)
    v2 = playbook_config(version=2, name="v2")
    after_v2 = validate_change(owner, after_deals, publish_payload(after_deals, v2, version=2))
    batch = deepcopy(after_v2)
    for item in batch["rooms"][0]["opportunities"]:
        item["playbookVersion"] = 2
    migrated = validate_change(owner, after_v2, batch)["rooms"][0]
    assert all(item["playbookVersion"] == 2 for item in migrated["opportunities"])
    assert [item["events"] for item in migrated["opportunities"]] == [
        item["events"] for item in after_v2["rooms"][0]["opportunities"]]


def project_for_playbook(configs, active_version, opportunities):
    brand = {**PROJECT["brand"], "playbook": configs[0]["base"] if configs else "wholesale",
             "playbookConfig": next(item for item in configs if item["version"] == active_version) if configs else None,
             "playbookHistory": configs}
    if brand["playbookConfig"] is None:
        brand.pop("playbookConfig")
    return {**PROJECT, "brand": brand, "opportunities": opportunities}


def test_backend_opportunity_and_local_reply_use_the_pinned_playbook_version():
    v1 = playbook_config()
    v1["stageGaps"]["evaluation"] = ["scope"]
    v2 = playbook_config(version=2, name="Services v2")
    v2["base"] = "services"
    v2["visibleStages"] = default_stages("services")
    v2["stageLabels"] = {stage: {"en": f"Label {stage}", "zh": f"階段 {stage}"} for stage in v2["visibleStages"]}
    v2["stageGaps"] = {stage: default_stage_gaps("services", stage) for stage in v2["visibleStages"]}
    v2["stageGaps"]["discovery"] = ["terms"]
    v2["gapQuestions"] = {**default_gap_questions("services"), "terms": {"en": "Custom services terms?", "zh": "自訂服務條款？"}}
    v2["gapActions"] = {**default_gap_actions("services"), "terms": {"en": "Custom services action", "zh": "自訂服務行動"}}
    alpha = deal("alpha", "Alpha rice")
    alpha["playbookVersion"] = 1
    alpha["events"] = [dict(update("alpha-one", stage="identified"), gaps=["volume"], topics=[])]
    beta = deal("beta", "Beta advisory")
    beta["playbookVersion"] = 2
    beta["events"] = [dict(update("beta-one", stage="identified"), gaps=["needs"], topics=[])]
    project = project_for_playbook([v1, v2], 2, [alpha, beta])
    brief = {**BASE, "market": "UK", "product": "Thai rice"}

    def require(text):
        return AssistantRequest(brandId="golden", threadId="playbook-test", clientMessageId="msg",
                                revision=1, text=text, lang="en", brief=brief, source=False,
                                selected=[], activeId="B01", mode="simulation")

    # Alpha is pinned to v1; evaluation is visible and uses the v1 qualification gap.
    alpha_plan = opportunity_plan(require("Longdan Alpha rice received samples and the team is evaluating them."),
                                  project, {}, None)
    assert alpha_plan["assistant"]["opportunity"]["dealId"] == "alpha"
    assert alpha_plan["assistant"]["opportunity"]["priority"] == "scope"

    # Beta is pinned to v2 services; discovery qualification comes from v2.
    beta_plan = opportunity_plan(require("Longdan Beta advisory received samples and is evaluating them."),
                                 project, {}, None)
    assert beta_plan["assistant"]["opportunity"]["dealId"] == "beta"
    assert beta_plan["assistant"]["opportunity"]["stage"] == "discovery"
    assert beta_plan["assistant"]["opportunity"]["priority"] == "terms"

    # Local outbound and objection drafts use the pinned version's wording while
    # retaining the buyer greeting, approved signature and evidence boundaries.
    v1["templates"]["followup"] = {
        "subject": {"en": "Custom follow-up: {opportunity}", "zh": "自訂跟進：{opportunity}"},
        "opening": {"en": "Custom follow-up opening for {opportunity}.", "zh": "自訂跟進開頭：{opportunity}。"},
    }
    v1["templates"]["objection"] = {
        "subject": {"en": "Custom objection subject", "zh": "自訂異議主旨"},
        "opening": {"en": "Custom objection opening for {opportunity}.", "zh": "自訂異議開頭：{opportunity}。"},
    }
    v1["gapQuestions"]["feedback"] = {"en": "Custom feedback question?", "zh": "自訂試食問題？"}
    v1["gapQuestions"]["needs"] = {"en": "Custom needs question?", "zh": "自訂需要問題？"}
    reply_deal = deal("reply-jasmine", "Jasmine rice")
    reply_deal["playbookVersion"] = 1
    reply_deal["events"] = [update("reply-event", stage="evaluation")]
    reply_deal["events"][0]["gaps"] = ["feedback", "volume"]
    reply_project = project_for_playbook([v1, v2], 1, [reply_deal])
    reply_project["brand"]["playbook"] = "wholesale"
    stage_plan = turn("Show opportunities for Longdan", project=reply_project, source=False, mode="simulation")
    outbound_thread = committed(stage_plan)
    outbound_thread["source"] = False
    approved = {
        "sourceId": stage_plan["id"], "buyerId": "B01", "signals": [], "language": "en",
        "tone": "warm", "concise": False, "preferences": False, "outbound": True,
        "links": [{"dealId": "reply-jasmine", "lastEventId": "reply-event"}],
    }
    req = AssistantRequest(brandId="golden", threadId="test", clientMessageId="outbound", revision=2,
                           text="Prepare follow-up", lang="en", brief=outbound_thread["brief"], source=False,
                           selected=outbound_thread["selected"], activeId="B01", mode="simulation",
                           replyApproval=approved)
    outbound = run_turn(req, reply_project, outbound_thread, True)["assistant"]["reply"]
    assert outbound["draft"]["subject"] == "Custom follow-up: Jasmine rice"
    assert outbound["draft"]["body"].startswith("Hello Longdan team,")
    assert "Custom follow-up opening for Jasmine rice." in outbound["draft"]["body"]
    assert "Custom feedback question?" in outbound["draft"]["body"]
    assert outbound["draft"]["body"].endswith("Best regards,\nGolden Resources")

    # Inbound objection wording uses the pinned version too.
    review_plan = turn("Buyer reply from Longdan: The samples were well received. Could you share next steps?",
                       project=reply_project, source=False, mode="simulation")
    thread = committed(review_plan)
    thread["source"] = False
    objection = {
        "sourceId": review_plan["id"], "buyerId": "B01", "signals": ["positive"], "language": "en",
        "tone": "warm", "concise": False, "preferences": False, "links": [],
    }
    inbound_req = AssistantRequest(brandId="golden", threadId="test", clientMessageId="objection",
                                   revision=2, text="Prepare reply", lang="en", brief=thread["brief"],
                                   source=False, selected=thread["selected"], activeId="B01",
                                   mode="simulation", replyApproval=objection)
    objection_project = project_for_playbook([v1], 1, [])
    objection_result = run_turn(inbound_req, objection_project, thread, True)["assistant"]["reply"]
    assert objection_result["draft"]["subject"] == "Custom objection subject"
    assert "Custom objection opening for" in objection_result["draft"]["body"]
    assert "Custom needs question?" in objection_result["draft"]["body"]
    assert objection_result["draft"]["body"].startswith("Hello Longdan team,")
    assert objection_result["draft"]["body"].endswith("Best regards,\nGolden Resources")
