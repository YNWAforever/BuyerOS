"""Built-in defaults and bounded helpers for brand-level playbook versions."""
from copy import deepcopy

BASES = ("wholesale", "services", "partnership", "agency", "saas")
RELATIONSHIP_BASES = {"services", "partnership", "agency", "saas"}
STAGES = (
    "identified", "contacted", "interested", "discovery", "meeting", "sample",
    "evaluation", "proposal", "quotation", "negotiation", "won", "lost",
)
CLOSED_STAGES = {"won", "lost"}
GAPS = ("needs", "scope", "format", "feedback", "volume", "approver", "timing",
        "budget", "decision", "terms")
BASE_GAPS = {
    "wholesale": GAPS,
    "services": ("needs", "scope", "approver", "timing", "budget", "decision", "terms"),
    "partnership": ("needs", "scope", "approver", "timing", "budget", "decision", "terms"),
    "agency": ("needs", "scope", "approver", "timing", "budget", "decision", "terms"),
    "saas": ("needs", "scope", "approver", "timing", "budget", "decision", "terms"),
}
STAGE_LABELS = {
    "identified": {"en": "Identified", "zh": "已識別"},
    "contacted": {"en": "Contacted", "zh": "已聯絡"},
    "interested": {"en": "Interested", "zh": "有興趣"},
    "discovery": {"en": "Discovery", "zh": "需求了解"},
    "meeting": {"en": "Meeting completed", "zh": "已開會"},
    "sample": {"en": "Sample requested", "zh": "要求樣辦"},
    "evaluation": {"en": "Sample evaluation", "zh": "樣辦評估中"},
    "proposal": {"en": "Proposal requested", "zh": "方案提案"},
    "quotation": {"en": "Quotation requested", "zh": "要求報價"},
    "negotiation": {"en": "Negotiation", "zh": "洽談中"},
    "won": {"en": "Won", "zh": "已成交"},
    "lost": {"en": "Lost", "zh": "未能成交"},
}
DEFAULT_STAGES = {
    "wholesale": ("identified", "contacted", "interested", "meeting", "sample",
                  "evaluation", "quotation", "negotiation", "won", "lost"),
    "services": ("identified", "contacted", "discovery", "proposal", "negotiation", "won", "lost"),
    "partnership": ("identified", "contacted", "discovery", "evaluation", "proposal",
                    "negotiation", "won", "lost"),
    "agency": ("identified", "contacted", "discovery", "proposal", "negotiation", "won", "lost"),
    "saas": ("identified", "contacted", "discovery", "evaluation", "proposal",
             "negotiation", "won", "lost"),
}
WHOLESALE_GAPS = {
    "identified": ["needs", "approver"],
    "contacted": ["needs", "timing"],
    "interested": ["needs", "format", "volume"],
    "discovery": ["scope", "budget", "decision"],
    "meeting": ["needs", "approver", "timing"],
    "sample": ["format", "timing"],
    "evaluation": ["feedback", "volume", "approver"],
    "proposal": ["scope", "timing", "budget", "decision"],
    "quotation": ["volume", "format", "timing"],
    "negotiation": ["terms", "approver", "timing"],
    "won": [],
    "lost": [],
}
SERVICE_GAPS = {
    "identified": ["needs", "approver"],
    "contacted": ["needs", "timing"],
    "interested": ["needs", "scope", "decision"],
    "discovery": ["scope", "budget", "decision"],
    "meeting": ["needs", "scope", "approver"],
    "sample": ["scope", "timing"],
    "evaluation": ["scope", "decision", "timing"],
    "proposal": ["scope", "timing", "budget", "decision"],
    "quotation": ["scope", "budget", "timing"],
    "negotiation": ["terms", "approver", "timing"],
    "won": [],
    "lost": [],
}
PARTNER_GAPS = {
    "identified": ["needs", "approver"],
    "contacted": ["needs", "timing"],
    "interested": ["needs", "scope", "decision"],
    "discovery": ["scope", "approver", "decision"],
    "meeting": ["scope", "approver", "timing"],
    "sample": ["scope", "timing"],
    "evaluation": ["scope", "decision", "timing"],
    "proposal": ["scope", "timing", "decision"],
    "quotation": ["scope", "terms", "timing"],
    "negotiation": ["terms", "approver", "timing"],
    "won": [],
    "lost": [],
}
STAGE_GAPS = {
    "wholesale": WHOLESALE_GAPS, "services": SERVICE_GAPS, "partnership": PARTNER_GAPS,
    "agency": SERVICE_GAPS, "saas": PARTNER_GAPS,
}

_BASE_QUESTIONS = {
    "needs": {"en": "Which requirements should we prioritize?", "zh": "你哋最重視邊啲採購條件？"},
    "scope": {"en": "Which outcomes matter most for the first phase?", "zh": "第一階段你最重視邊啲成果？"},
    "format": {"en": "Which pack sizes would you prefer?", "zh": "你哋想要邊啲包裝規格？"},
    "feedback": {"en": "Could you share your feedback on the samples?", "zh": "方便分享試食樣辦後嘅意見嗎？"},
    "volume": {"en": "What order volume are you considering?", "zh": "你哋預計訂購量大概係幾多？"},
    "approver": {"en": "Who else should we include in the review?", "zh": "仲有邊位同事會一齊評估？"},
    "timing": {"en": "When would be a good time to follow up?", "zh": "幾時方便再跟進？"},
    "budget": {"en": "What budget range should we plan around?", "zh": "你哋嘅預算範圍大概係點？"},
    "decision": {"en": "Who needs to review the proposal before a decision?", "zh": "邊位需要審閱提案先可以決定？"},
    "terms": {"en": "Which terms would you like to discuss further?", "zh": "你哋想再傾邊啲條款？"},
}
_SERVICE_QUESTIONS = {
    "needs": {"en": "Which business outcome matters most for this engagement?", "zh": "今次合作最想改善邊個商業成果？"},
    "scope": {"en": "What should the first phase include, and what is out of scope?", "zh": "第一階段包括啲咩，又有啲咩唔包括？"},
    "approver": {"en": "Who will sponsor the work and who will own it day to day?", "zh": "邊位贊助今次合作，邊位負責日常跟進？"},
    "decision": {"en": "What has to happen before your team can approve the proposal?", "zh": "你哋團隊批核方案前需要完成啲咩？"},
}
_PARTNER_QUESTIONS = {
    "needs": {"en": "What customer problem should we solve together?", "zh": "我哋想一齊解決買家邊個問題？"},
    "scope": {"en": "Which customer segment and joint activities should the pilot cover?", "zh": "試點會針對邊個客群同聯合活動？"},
    "approver": {"en": "Who owns the partnership on each side?", "zh": "雙方分別由邊位負責呢個合作？"},
    "decision": {"en": "Which commercial, legal or operational approvals are needed?", "zh": "需要邊啲商業、法律或營運批核？"},
}
_AGENCY_QUESTIONS = {
    "needs": {"en": "Which retainer outcome matters most for this client?", "zh": "今次月費合作最想達成邊個成果？"},
    "scope": {"en": "Which deliverables and review cycles should the retainer cover?", "zh": "月費合作包括邊啲交付同覆核週期？"},
    "approver": {"en": "Who will sponsor the retainer and approve scope changes?", "zh": "邊位贊助月費合作同批核範圍變更？"},
    "decision": {"en": "What must the client approve before starting the engagement?", "zh": "開始合作前客戶需要批核啲咩？"},
}
_SAAS_QUESTIONS = {
    "needs": {"en": "Which use case should the pilot validate?", "zh": "試點最想驗證邊個使用情景？"},
    "scope": {"en": "Which teams, seats and integrations should the pilot cover?", "zh": "試點包括邊啲團隊、席數同整合？"},
    "approver": {"en": "Who owns the evaluation and who signs the contract?", "zh": "邊位負責評估，邊位批核合約？"},
    "decision": {"en": "What security, procurement or legal reviews are required?", "zh": "需要邊啲安全、採購或法律審核？"},
}

_BASE_ACTIONS = {
    "needs": {"en": "Ask what matters most in their buying decision", "zh": "了解最重要嘅採購條件"},
    "scope": {"en": "Confirm the scope and priority outcome", "zh": "確認工作範圍同優先成果"},
    "format": {"en": "Confirm the pack size before preparing samples", "zh": "準備樣辦前確認包裝規格"},
    "feedback": {"en": "Ask for feedback on the samples", "zh": "了解買家對樣辦嘅意見"},
    "volume": {"en": "Confirm the expected order volume", "zh": "確認預計訂購量"},
    "approver": {"en": "Find out who signs off the order", "zh": "確認邊位負責批核訂單"},
    "timing": {"en": "Ask when the team will decide", "zh": "確認買家幾時會有決定"},
    "budget": {"en": "Clarify the budget and commercial priorities", "zh": "了解預算同商業安排"},
    "decision": {"en": "Map the decision process and stakeholders", "zh": "了解決策流程同相關同事"},
    "terms": {"en": "Clarify which terms are still open", "zh": "確認仲有咩條款要傾"},
}
_SERVICE_ACTIONS = {
    "needs": {"en": "Clarify the business outcome and success measures", "zh": "確認商業成果同成功指標"},
    "scope": {"en": "Confirm the first-phase outcomes, stakeholders and boundaries", "zh": "確認第一階段成果、持份者同界線"},
    "approver": {"en": "Identify the executive sponsor and day-to-day owner", "zh": "確認高層贊助人同日常負責人"},
    "decision": {"en": "Agree the evaluation and sign-off path", "zh": "確認評估同批核流程"},
}
_PARTNER_ACTIONS = {
    "needs": {"en": "Confirm the joint value proposition and partner motion", "zh": "確認共同價值同合作模式"},
    "scope": {"en": "Agree the pilot segment, joint activities and success measures", "zh": "同意試點客群、聯合行動同成功指標"},
    "approver": {"en": "Identify the owner and sponsor on both sides", "zh": "確認雙方負責人同贊助人"},
    "decision": {"en": "Align commercial, legal and operational approvals", "zh": "對齊商業、法律同營運批核"},
}
_AGENCY_ACTIONS = {
    "needs": {"en": "Confirm the retainer outcome and success measures", "zh": "確認月費合作成果同成功指標"},
    "scope": {"en": "Agree deliverables, review cycles and boundaries", "zh": "同意交付、覆核週期同範圍界線"},
    "approver": {"en": "Identify the sponsor and day-to-day approver", "zh": "確認贊助人同日常批核人"},
    "decision": {"en": "Agree the onboarding and sign-off path", "zh": "確認開始合作同批核流程"},
}
_SAAS_ACTIONS = {
    "needs": {"en": "Confirm the pilot use case and success measures", "zh": "確認試點使用情景同成功指標"},
    "scope": {"en": "Agree the teams, seats and integrations for the pilot", "zh": "同意試點團隊、席數同整合"},
    "approver": {"en": "Identify the evaluation owner and contract signer", "zh": "確認評估負責人同合約批核人"},
    "decision": {"en": "Map the security, procurement and legal review path", "zh": "了解安全、採購同法律審核流程"},
}

_CADENCE_QUESTIONS = {
    "wholesale": [
        {"en": "Which product requirement should we prioritize?", "zh": "我哋應該先了解邊個產品要求？"},
        {"en": "Would pack specifications or samples help the evaluation?", "zh": "包裝規格或者樣辦會唔會幫到你哋評估？"},
        {"en": "Which approved product details would be most useful to review?", "zh": "邊啲已批准產品資料最值得同你哋一齊睇？"},
        {"en": "Should we continue the conversation or close it for now?", "zh": "我哋應該繼續定係暫時結束今次聯絡？"},
    ],
    "services": [
        {"en": "Which business outcome should the first phase improve?", "zh": "第一階段最想改善邊個商業成果？"},
        {"en": "Which stakeholders should shape the scope and success measures?", "zh": "邊啲持份者應該一齊確定範圍同成功指標？"},
        {"en": "Would an approved example or working session help the review?", "zh": "已批准嘅例子或者工作會議會唔會有助評估？"},
        {"en": "Should we continue shaping the engagement or pause for now?", "zh": "我哋應該繼續構思合作定係暫時暫停？"},
    ],
    "partnership": [
        {"en": "Which customer problem should we solve together?", "zh": "我哋想一齊解決買家邊個問題？"},
        {"en": "Which pilot segment and joint activities should we shape?", "zh": "試點會針對邊個客群同聯合活動？"},
        {"en": "Would a joint working session with a clear agenda help?", "zh": "有清晰議程嘅聯合工作會議會唔會有幫助？"},
        {"en": "Should we continue the partnership discussion or pause it?", "zh": "我哋應該繼續定係暫停合作討論？"},
    ],
    "agency": [
        {"en": "Which retainer outcome should we focus on first?", "zh": "我哋應該先聚焦邊個合作成果？"},
        {"en": "Which deliverables and review cadence would shape the scope?", "zh": "邊啲交付同覆核節奏會影響範圍？"},
        {"en": "Would an approved example or working session help the review?", "zh": "已批准例子或者工作會議會唔會有助評估？"},
        {"en": "Should we continue scoping the retainer or pause for now?", "zh": "我哋應該繼續構思月費合作定係暫時暫停？"},
    ],
    "saas": [
        {"en": "Which workflow should the pilot improve?", "zh": "試點最想改善邊個工作流程？"},
        {"en": "Which users, data sources and integrations should the pilot cover?", "zh": "試點會涉及邊啲用戶、資料來源同整合？"},
        {"en": "Would a technical or security review help the evaluation?", "zh": "技術或者安全審核會唔會有助評估？"},
        {"en": "Should we continue the pilot discussion or pause it?", "zh": "我哋應該繼續討論試點定係暫時暫停？"},
    ],
}
_CADENCE_GOALS = {
    "wholesale": [
        {"en": "Introduction", "zh": "首次介紹"},
        {"en": "Follow-up", "zh": "跟進"},
        {"en": "Value reminder", "zh": "價值提醒"},
        {"en": "Closing check-in", "zh": "結束前確認"},
    ],
    "partnership": [
        {"en": "Partnership introduction", "zh": "首次介紹"},
        {"en": "Joint follow-up", "zh": "跟進"},
        {"en": "Working session invitation", "zh": "價值提醒"},
        {"en": "Closing check-in", "zh": "結束前確認"},
    ],
    "agency": [
        {"en": "Agency introduction", "zh": "首次介紹"},
        {"en": "Scoping follow-up", "zh": "跟進"},
        {"en": "Value reminder", "zh": "價值提醒"},
        {"en": "Closing check-in", "zh": "結束前確認"},
    ],
    "saas": [
        {"en": "SaaS introduction", "zh": "首次介紹"},
        {"en": "Use-case follow-up", "zh": "跟進"},
        {"en": "Pilot review", "zh": "價值提醒"},
        {"en": "Closing check-in", "zh": "結束前確認"},
    ],
}
_CADENCE_OFFSETS = {
    "wholesale": (0, 3, 7, 14),
    "services": (0, 5, 7, 14),
    "partnership": (0, 4, 10, 18),
    "agency": (0, 5, 7, 14),
    "saas": (0, 4, 10, 18),
}
DEFAULT_TEMPLATES = {
    "followup": {
        "subject": {"en": "Following up on {opportunity}", "zh": "跟進{opportunity}"},
        "opening": {"en": "I’m following up about {opportunity}.", "zh": "想跟進一下{opportunity}嘅安排。"},
    },
    "objection": {
        "subject": {"en": "Following up on your feedback", "zh": "跟進你哋嘅意見"},
        "opening": {"en": "Thank you for sharing your feedback.", "zh": "多謝你哋分享意見。"},
    },
}


def _copy(value):
    return {"en": value["en"], "zh": value["zh"]}


def allowed_gaps(base):
    return BASE_GAPS.get(base, BASE_GAPS["wholesale"])


def default_stages(base):
    return list(DEFAULT_STAGES.get(base, DEFAULT_STAGES["wholesale"]))


def default_stage_gaps(base, stage):
    return list(STAGE_GAPS.get(base, WHOLESALE_GAPS).get(stage, []))


def default_gap_questions(base):
    override = {
        "services": _SERVICE_QUESTIONS, "partnership": _PARTNER_QUESTIONS,
        "agency": _AGENCY_QUESTIONS, "saas": _SAAS_QUESTIONS,
    }.get(base, {})
    return {gap: _copy(override.get(gap, _BASE_QUESTIONS[gap])) for gap in allowed_gaps(base)}


def default_gap_actions(base):
    override = {
        "services": _SERVICE_ACTIONS, "partnership": _PARTNER_ACTIONS,
        "agency": _AGENCY_ACTIONS, "saas": _SAAS_ACTIONS,
    }.get(base, {})
    return {gap: _copy(override.get(gap, _BASE_ACTIONS[gap])) for gap in allowed_gaps(base)}


def default_cadence(base):
    pack = base if base in {"services", "partnership", "agency", "saas"} else "wholesale"
    goals = _CADENCE_GOALS.get(pack, _CADENCE_GOALS["wholesale"])
    return [{
        "step": index + 1,
        "afterDays": _CADENCE_OFFSETS[pack][index],
        "channel": "email",
        "goal": _copy(goals[index]),
        "question": _copy(_CADENCE_QUESTIONS[pack][index]),
    } for index in range(4)]


def default_templates():
    return deepcopy(DEFAULT_TEMPLATES)


def normalize_body(config, base):
    """Return the canonical playbook body shared by versions, proposals and templates."""
    result = deepcopy(config)
    result["base"] = base
    visible = list(result.get("visibleStages") or default_stages(base))
    result["visibleStages"] = visible
    labels = result.get("stageLabels") or {}
    result["stageLabels"] = {
        stage: _copy(labels.get(stage) or STAGE_LABELS[stage]) for stage in visible
    }
    provided_gaps = result.get("stageGaps") or {}
    result["stageGaps"] = {
        stage: [] if stage in CLOSED_STAGES else list(
            provided_gaps[stage] if stage in provided_gaps else default_stage_gaps(base, stage)
        )
        for stage in visible
    }
    questions = default_gap_questions(base)
    questions.update(result.get("gapQuestions") or {})
    result["gapQuestions"] = {gap: _copy(questions[gap]) for gap in allowed_gaps(base)}
    actions = default_gap_actions(base)
    actions.update(result.get("gapActions") or {})
    result["gapActions"] = {gap: _copy(actions[gap]) for gap in allowed_gaps(base)}
    visible_set = set(result["visibleStages"])
    steps = []
    for item in result.get("cadence") or default_cadence(base):
        step = {
            "step": item["step"],
            "afterDays": item["afterDays"],
            "channel": item.get("channel") or "email",
            "goal": _copy(item["goal"]),
            "question": _copy(item["question"]),
        }
        variants = {
            variant["stage"]: variant for variant in (item.get("stageCopy") or [])
            if variant.get("stage") in visible_set and variant.get("stage") not in CLOSED_STAGES
        }
        if variants:
            step["stageCopy"] = [
                {"stage": stage, "goal": _copy(variants[stage]["goal"]),
                 "question": _copy(variants[stage]["question"])}
                for stage in STAGES if stage in variants
            ]
        steps.append(step)
    result["cadence"] = steps
    stops = {stage for stage in (result.get("cadenceStops") or []) if stage in visible_set}
    if stops:
        result["cadenceStops"] = [stage for stage in STAGES if stage in stops]
    templates = result.get("templates") or {}
    defaults = default_templates()
    result["templates"] = {
        kind: {
            part: _copy((templates.get(kind) or {}).get(part) or defaults[kind][part])
            for part in ("subject", "opening")
        }
        for kind in ("followup", "objection")
    }
    return {
        "base": result["base"],
        "name": result.get("name", ""),
        "summary": result.get("summary", ""),
        "visibleStages": result["visibleStages"],
        "stageLabels": result["stageLabels"],
        "stageGaps": result["stageGaps"],
        "gapQuestions": result["gapQuestions"],
        "gapActions": result["gapActions"],
        "cadence": result["cadence"],
        "templates": result["templates"],
        **({"cadenceStops": result["cadenceStops"]} if result.get("cadenceStops") else {}),
    }


def normalize_config(config, base):
    """Fill omitted sub-fields with the base defaults for an immutable published snapshot."""
    result = normalize_body(config, base)
    result["version"] = config.get("version", 1)
    result["publishedBy"] = config.get("publishedBy", "")
    result["publishedAt"] = config.get("publishedAt", "")
    return result


def default_playbook_body(base):
    base = base if base in BASES else "wholesale"
    return normalize_body({
        "base": base,
        "name": "",
        "summary": "",
        "visibleStages": default_stages(base),
        "cadence": default_cadence(base),
        "templates": default_templates(),
    }, base)


def playbook_changed_sections(before, after):
    base_left = (before or {}).get("base") or (after or {}).get("base") or "wholesale"
    base_right = (after or {}).get("base") or base_left
    left = normalize_body(before, base_left) if before else default_playbook_body(base_left)
    right = normalize_body(after, base_right)
    changed = []
    if left["base"] != right["base"]:
        changed.append("base")
    if left["name"] != right["name"] or left["summary"] != right["summary"]:
        changed.append("profile")
    if left["visibleStages"] != right["visibleStages"] or left["stageLabels"] != right["stageLabels"]:
        changed.append("stages")
    if left["stageGaps"] != right["stageGaps"]:
        changed.append("stageGaps")
    if left["gapActions"] != right["gapActions"]:
        changed.append("gapActions")
    if left["gapQuestions"] != right["gapQuestions"]:
        changed.append("gapQuestions")
    if left["cadence"] != right["cadence"]:
        changed.append("cadence")
    if left.get("cadenceStops", []) != right.get("cadenceStops", []):
        changed.append("cadenceStops")
    if left["templates"] != right["templates"]:
        changed.append("templates")
    return changed


def resolve_playbook(brand, deal=None):
    """Resolve built-in or published configuration for a brand or a pinned opportunity."""
    brand = brand or {}
    base = brand.get("playbook") if brand.get("playbook") in BASES else "wholesale"
    if deal is not None:
        version = deal.get("playbookVersion")
        if version is not None:
            for config in brand.get("playbookHistory") or []:
                if config.get("version") == version:
                    return {"base": config.get("base", base), "config": config, "version": version}
            return {"base": base, "config": None, "version": None}
        return {"base": base, "config": None, "version": None}
    active = brand.get("playbookConfig")
    if active:
        return {"base": active.get("base", base), "config": active, "version": active.get("version")}
    return {"base": base, "config": None, "version": None}


def configured_stages(resolved):
    config = resolved.get("config")
    if config and config.get("visibleStages"):
        return list(config["visibleStages"])
    return default_stages(resolved.get("base") or "wholesale")


def configured_stage_gaps(resolved, stage):
    config = resolved.get("config")
    if config and stage in (config.get("stageGaps") or {}):
        return list(config["stageGaps"][stage])
    return default_stage_gaps(resolved.get("base") or "wholesale", stage)


def configured_question(resolved, gap):
    config = resolved.get("config")
    if config and (config.get("gapQuestions") or {}).get(gap):
        return _copy(config["gapQuestions"][gap])
    base = resolved.get("base") or "wholesale"
    return default_gap_questions(base).get(gap, _copy(_BASE_QUESTIONS["needs"]))


def configured_action(resolved, gap):
    config = resolved.get("config")
    if config and (config.get("gapActions") or {}).get(gap):
        return _copy(config["gapActions"][gap])
    base = resolved.get("base") or "wholesale"
    return default_gap_actions(base).get(gap, _copy(_BASE_ACTIONS["needs"]))


def configured_cadence(resolved, stage=None):
    config = resolved.get("config")
    if config and config.get("cadence"):
        steps = deepcopy(config["cadence"])
    else:
        steps = default_cadence(resolved.get("base") or "wholesale")
    if stage:
        for step in steps:
            variant = next((item for item in (step.get("stageCopy") or [])
                            if item.get("stage") == stage), None)
            if variant:
                step["goal"] = _copy(variant["goal"])
                step["question"] = _copy(variant["question"])
                step["stageApplied"] = stage
    return steps


def configured_cadence_stops(resolved):
    config = resolved.get("config")
    if config and config.get("cadenceStops"):
        return list(config["cadenceStops"])
    return []


def configured_templates(resolved):
    config = resolved.get("config")
    if config and config.get("templates"):
        return deepcopy(config["templates"])
    return default_templates()


def render_copy(value, *, opportunity=""):
    if not isinstance(value, str):
        return ""
    return value.replace("{opportunity}", opportunity)
