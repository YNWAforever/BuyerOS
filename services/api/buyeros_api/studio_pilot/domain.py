"""Authorise the narrow pilot operations every time a private working copy is read or replaced."""
from copy import deepcopy
from datetime import date, datetime, timezone
from hashlib import sha256
import json
import re

from fastapi import HTTPException
from pydantic import ValidationError

from .documents import approved_knowledge_documents
from .insights import learning_proposals
from .records import PROJECT_IDS, may_write, projects_for
from .schema import Archive
from .playbooks import (
    BASES, CLOSED_STAGES, STAGES, allowed_gaps, default_gap_questions, normalize_body, normalize_config,
)


def access_version(actor):
    return sha256(json.dumps([
        actor.id, actor.role, actor.policy,
        getattr(actor, "workspace_id", None), getattr(actor, "workspace_role", None),
    ], sort_keys=True).encode()).hexdigest()


def require(ok, reason="access_changed"):
    if not ok:
        raise HTTPException(403, reason)


def index(rows, key="id"):
    result = {r[key]:r for r in rows}
    require(len(result)==len(rows),"duplicate_key")
    return result


def _dependencies(thread):
    ids=set(thread["selected"])
    ids.add(thread.get("meeting",{}).get("buyerId"))
    ids.update(note["buyerId"] for note in thread.get("previousMeetings",[]))
    ids.update(line.get("buyerId") for line in thread["log"])
    ids.update([thread.get("activeId"), thread.get("requestedBuyer"), thread.get("plan",{}).get("buyerId")])
    result=thread.get("plan",{}).get("assistant",{})
    ids.add(result.get("emailBuyerId"))
    ids.update(result.get("order",[]))
    ids.update(row["buyerId"] for row in result.get("emails",[]))
    ids.update(result.get("versions",{}))
    for draft in _work(thread):
        ids.add(draft["buyerId"])
    ids.discard(None)
    file_needed=thread["source"] or bool(result.get("sourceVersion")) or any(line.get("citation") for line in thread["log"])
    file_needed=file_needed or any(d.get("sourceVersion") for d in _work(thread))
    return ids,file_needed


def _work(thread):
    return ([thread["working"]] if thread.get("working") else []) + list(thread.get("pending",{}).values())


def _visible(room, project):
    result=deepcopy(room)
    known={item["id"] for item in project.get("buyers",[])+room["manual"]}
    def permitted(thread):
        ids,uses_file=_dependencies(thread)
        return ids<=known and (not uses_file or bool(project.get("source")))
    result["threads"]=[t for t in result["threads"] if permitted(t)]
    by_id={item["id"]:item for item in project.get("buyers",[])+room["manual"]}
    def current(note):
        buyer=by_id.get(note["buyerId"],{})
        return (buyer.get("eligibility")=="accepted" and not buyer.get("unclassified")
                and buyer.get("version")==note["buyerVersion"])
    if "buyerNotes" in result:
        result["buyerNotes"]=[n for n in result["buyerNotes"] if current(n)]
    if "proposalBriefs" in result and result["proposalBriefs"] is not None:
        result["proposalBriefs"]=[b for b in result["proposalBriefs"] if current(b)]
    if "opportunities" in result:
        result["opportunities"]=[d for d in result["opportunities"] if current(d)]
    if "followups" in result:
        visible_deals={d["id"] for d in result.get("opportunities",[])}
        result["followups"]=[f for f in result["followups"] if f["dealId"] in visible_deals]
    if "cadenceEvents" in result:
        visible_deals={d["id"] for d in result.get("opportunities",[])}
        result["cadenceEvents"]=[e for e in result["cadenceEvents"] if e["dealId"] in visible_deals]
    if "buyerContacts" in result:
        result["buyerContacts"]=[c for c in result["buyerContacts"] if current({
            "buyerId":c["buyerId"],"buyerVersion":c["buyerVersion"]})]
    if "mailboxItems" in result:
        current_ids={x["buyerId"] for x in result.get("buyerContacts",[])}
        result["mailboxItems"]=[item for item in result["mailboxItems"]
                                if not item.get("buyerId") or item["buyerId"] in current_ids]
    result["threads"]=[t for t in result["threads"] if (not t.get("meeting") or current(t["meeting"]))
                       and all(current(n) for n in t.get("previousMeetings",[]))]
    document_versions={item["id"]:item.get("version",1) for item in result.get("documents",[])}
    document_versions.update({item["id"]:item["version"] for item in
                              approved_knowledge_documents(result.get("knowledgeEntries", []))})
    for thread in result["threads"]:
        plan=thread.get("plan",{}).get("assistant")
        if not plan:
            continue
        document=plan.get("document") or {}
        citations=document.get("citations") or ([document["citation"]] if document.get("citation") else [])
        document_stale=any(
            not isinstance(citation,dict) or citation.get("docId") not in document_versions
            or document_versions[citation.get("docId")] != int(citation.get("docVersion") or 1)
            for citation in citations
        )
        invalid=(plan.get("sourceVersion") and plan["sourceVersion"]!=project.get("source",{}).get("version")
                 or any(by_id[bid].get("version",1)!=version for bid,version in plan["versions"].items())
                 or any(by_id[d["buyerId"]].get("eligibility")!="accepted" for d in plan["emails"])
                 or document_stale)
        if invalid:
            if document_stale and citations:
                archived_citations = deepcopy([citation for citation in citations
                                               if isinstance(citation, dict)])
                answer = plan.get("document") or {}
                answer_text = " ".join(
                    part for part in (str(answer.get("title") or "").strip(),
                                      str(answer.get("detail") or "").strip()) if part
                )
                if archived_citations and answer_text:
                    log = thread.setdefault("log", [])
                    last = log[-1] if log else None
                    same = (last and last.get("by") == "assistant"
                            and last.get("text") == answer_text
                            and last.get("citations") == archived_citations)
                    if not same:
                        log.append({"by": "assistant", "text": answer_text,
                                    "citations": archived_citations})
            # Never redisplay stale model results as the current answer.
            thread.pop("plan")
            thread.update(stage="blocked",blockedBy="stale")
    valid={t["id"] for t in result["threads"]}
    if result.get("active") not in valid:
        result.pop("active",None)
    if "fresh" in result and not permitted(result["fresh"]):
        result.pop("fresh")
    result["saved"]=[s for s in result["saved"] if s["threadId"] in valid and set(s["ids"])<=known]
    result["drafts"]=[d for d in result["drafts"] if d["threadId"] in valid and d["buyerId"] in known
                      and (not d.get("sourceVersion") or project.get("source"))]
    # Allocate the next version across the owner's full history, without
    # returning a hidden subject, thread ID, company outside scope or body.
    floor={}
    visible_ids={d["id"] for d in result["drafts"]}
    for draft in room["drafts"]:
        buyer=draft["buyerId"]
        if buyer in known and draft["id"] not in visible_ids:
            floor[buyer]=max(floor.get(buyer,0),draft["version"])
    if floor:
        result["versionFloor"]=floor
    return result


def read_view(actor,archive):
    allowed={p["brand"]["id"]:p for p in projects_for(actor,archive)}
    if archive is None:
        return None
    rooms=[_visible(r,allowed.get(r["brand"]["id"],{})) for r in archive["rooms"]
           if r["brand"]["id"] not in actor.policy.get("deniedBrands", [])
           and (r["brand"]["id"] in allowed or r["brand"]["id"] not in PROJECT_IDS)]
    if not rooms:
        return None
    active=archive["current"]
    if not any(r["brand"]["id"]==active for r in rooms):
        active=rooms[0]["brand"]["id"]
    return {**archive,"current":active,"rooms":rooms}


def _preference(item,scope):
    text=item["text"]
    require(item.get("scope","brand")==scope,"memory_scope")
    if item.get("channel"):
        values={"w":{"Prioritize wholesalers","優先睇批發商"},
                "r":{"Prioritize retailers","優先睇零售商"},
                "f":{"Prioritize foodservice","優先睇餐飲供應商"}}
        require(scope=="brand" and text in values[item["channel"]],"memory_channel")
        return "channel"
    if text in {"Use English","Use Chinese","用英文","用中文"}:
        return "language"
    require(text in {"Keep emails short","Use standard length","寫短啲","用標準長度"},"memory_text")
    return "length"


def _preferences(items,scope):
    require(len({_preference(m,scope) for m in items})==len(items),"duplicate_memory")


def _check_draft(draft,brand,eligible,source,write,former):
    require(draft["brandId"]==brand and draft["buyerId"] in eligible)
    # A downgrade may leave read access to previously authorised private records.
    if draft in former:
        return
    buyer=eligible[draft["buyerId"]]
    require(write and buyer.get("eligibility")=="accepted","draft_ineligible")
    require(draft.get("buyerVersion")==buyer["version"],"buyer_changed")
    if draft.get("sourceVersion"):
        require(source and draft["sourceVersion"]==source["version"],"source_changed")
    # All edits remain private working text. This endpoint cannot grant review,
    # approved grounding, publishing or delivery rights.
    if any(d["id"]==draft["id"] and (d["body"]!=draft["body"] or d["subject"]!=draft["subject"]) for d in former):
        require(draft.get("needsReview"),"manual_review")


def _check_opportunities(room, old, eligible, write, importing=False):
    before = index(old.get("opportunities", []))
    after = index(room.get("opportunities", []))
    if before == after:
        return
    require(write and room["enabled"] and before.keys() <= after.keys(), "opportunity_access")
    names = set()
    history_versions = {item.get("version") for item in room.get("playbookHistory", [])}
    active = (room.get("brand") or {}).get("playbookConfig")
    active_version = active.get("version") if active else None
    for key, deal in after.items():
        buyer = eligible.get(deal["buyerId"], {})
        require(deal["brandId"] == room["brand"]["id"] and buyer.get("eligibility") == "accepted"
                and not buyer.get("unclassified") and deal["buyerVersion"] == buyer.get("version"), "buyer_changed")
        version = deal.get("playbookVersion")
        if version is not None:
            require(version in history_versions, "playbook_version_unknown")
        title = " ".join(deal["name"].casefold().split())
        identity = (deal["buyerId"], title)
        require(title and identity not in names, "duplicate_opportunity")
        names.add(identity)
        if key in before:
            previous = before[key]
            require(all(deal[k] == previous[k] for k in ("buyerId","buyerVersion","brandId","name"))
                    and deal["events"][:len(previous["events"])] == previous["events"], "immutable_history")
            if deal.get("playbookVersion") != previous.get("playbookVersion"):
                # Moving an opportunity to another version is an explicit, isolated action.
                require(previous.get("playbookVersion") is not None or version is not None,
                        "playbook_version_unknown")
                require(version is not None and active_version is not None and version == active_version
                        and deal["events"] == previous["events"],
                        "playbook_migration_requires_explicit_change")
        elif not importing and active_version is not None:
            # New opportunities follow the brand's currently active published version.
            require(version == active_version, "playbook_version_required")
        stack = []
        index(deal["events"])
        for event in deal["events"]:
            if event["kind"] == "undo":
                require(stack and event["target"] == stack[-1], "invalid_undo")
                stack.pop()
                continue
            if event["kind"] == "update":
                require(event["note"].strip() and all(len(set(event[k])) == len(event[k]) for k in ("gaps","topics")),
                        "invalid_update")
            else:
                require(stack and event["body"].strip() and event["subject"].strip(), "invalid_draft")
            stack.append(event["id"])


def _check_followups(room, old, write):
    before = index(old.get("followups", []))
    after = index(room.get("followups", []))
    if before == after:
        return
    require(write and room["enabled"] and before.keys() <= after.keys(), "followup_access")
    deals = index(room["opportunities"])
    for key, record in after.items():
        if key in before:
            require(record == before[key], "immutable_history")
            continue
        deal = deals.get(record["dealId"])
        require(deal is not None and any(event["id"] == record["eventId"] for event in deal["events"]),
                "stale_followup")
        require(("channel" in record) == ("result" in record), "invalid_followup")
        require(record["status"] == "done" or "channel" not in record, "invalid_followup")
        if record.get("stage") is not None:
            require(record["status"] == "done" and record["stage"] in STAGES, "invalid_followup")
        if record.get("touch") is not None:
            require(record["status"] == "done" and record.get("channel") == "email"
                    and record.get("touch") in (1, 2, 3, 4), "invalid_followup")
        if record.get("outcomeReason") is not None:
            require(record["status"] == "done" and record.get("result") in
                    ("replied", "sample_requested", "quotation_requested", "won", "lost"),
                    "invalid_followup")
        provenance = {"simulation", "threadId", "draftId", "draftVersion", "subject", "body",
                      "approvalDigest", "packageDigest", "recipientEmail"}
        if provenance.intersection(record):
            require(record.get("simulation") is True and record.get("status") == "done"
                    and record.get("channel") == "email" and record.get("result") == "sent"
                    and all(record.get(key) is not None for key in ("threadId", "draftId", "draftVersion", "subject",
                                                                    "body", "approvalDigest", "packageDigest")),
                    "invalid_simulation_outreach")
        if record.get("replyToOutreachId"):
            prior = after.get(record["replyToOutreachId"])
            require(prior is not None and prior is not record and prior["dealId"] == record["dealId"]
                    and record.get("status") == "done" and record.get("result") not in (None, "sent", "no_response")
                    and prior.get("channel") == "email" and prior.get("result") in ("sent", "no_response"),
                    "invalid_reply_attribution")
        try:
            date.fromisoformat(record["dueDate"])
        except ValueError:
            require(False, "invalid_followup")


def _check_cadence_events(room, old, write):
    before = index(old.get("cadenceEvents", []))
    after = index(room.get("cadenceEvents", []))
    if before == after:
        return
    require(write and room["enabled"] and before.keys() <= after.keys(), "cadence_access")
    deals = index(room["opportunities"])
    for key, event in after.items():
        if key in before:
            require(event == before[key], "immutable_history")
            continue
        require(event["dealId"] in deals and event["reason"].strip(), "invalid_cadence_event")
        if event["action"] == "skip":
            require(event.get("touch") in (1, 2, 3, 4), "invalid_cadence_event")
        else:
            require(event.get("touch") is None, "invalid_cadence_event")


def _check_review_decisions(room, old, write, actor, importing):
    before = old.get("reviewDecisions", [])
    after = room.get("reviewDecisions", [])
    index(after)
    if before == after:
        return
    require(write and room["enabled"], "review_decision_access")
    require(after[:len(before)] == before, "review_decision_history_immutable")
    if importing:
        return
    entries = index(room.get("knowledgeEntries", []))
    documents = index(room.get("documents", []))
    prior_entries = index(old.get("knowledgeEntries", []))
    prior_docs = index(old.get("documents", []))
    stamp = _published_at()
    new_decisions = after[len(before):]
    candidates = {item["key"]: item["evidence"] for item in learning_proposals(old)} \
        if any(item["kind"] == "learning" for item in new_decisions) else {}
    for item in new_decisions:
        item["actorId"] = actor.id
        item["date"] = stamp
        action = item["action"]
        target = item.get("targetId")
        if item["kind"] == "learning":
            require(_is_owner(actor), "learning_owner")
            require(not item.get("assignedActorId"), "invalid_learning_decision")
            key = item["itemKey"]
            evidence = item.get("learningEvidence")
            require(action in {"resolved", "rejected", "reopened"}, "invalid_learning_decision")
            require(key in candidates, "learning_proposal_stale")
            if action in {"rejected", "reopened"}:
                if action == "rejected":
                    require((item.get("reason") or "").strip(), "review_rejection_reason")
                require(not target and item.get("targetVersion") is None
                        and not evidence, "invalid_learning_decision")
                continue
            require(evidence == candidates[key] and target, "learning_proposal_stale")
            _check_learning_handoff(room, old, entries, prior_entries, item, evidence)
            continue
        require(not item.get("learningEvidence"), "invalid_learning_decision")
        require(action == "assigned" or not item.get("assignedActorId"), "invalid_assignee")
        if action == "rejected":
            require((item.get("reason") or "").strip(), "review_rejection_reason")
        if action == "renewed":
            require(item["kind"] == "document" and target in documents and target in prior_docs
                    and documents[target].get("reviewBy", "") > prior_docs[target].get("reviewBy", ""),
                    "review_document_renewal")
        if action in ("approved", "edited") or (item["kind"] == "knowledge" and action == "rejected"):
            require(item["kind"] == "knowledge" and target in entries and target in prior_entries
                    and entries[target]["version"] == item.get("targetVersion")
                    and entries[target]["version"] > prior_entries[target]["version"],
                    "review_knowledge_target")
            if action == "approved":
                allowed_prior = (prior_entries[target]["status"] == "in_review"
                                 or (prior_entries[target]["status"] == "draft"
                                     and prior_entries[target].get("sourceKnowledgeId")))
                require(entries[target]["status"] == "approved" and allowed_prior
                        and entries[target]["approvedBy"] == actor.id, "review_knowledge_approval")
            if action == "rejected":
                require(entries[target]["status"] == "draft" and prior_entries[target]["status"] == "in_review",
                        "review_knowledge_rejection")
        if action == "retired":
            require(item["kind"] == "knowledge" and target in entries and target in prior_entries
                    and entries[target]["version"] == item.get("targetVersion")
                    and entries[target]["version"] > prior_entries[target]["version"]
                    and entries[target]["status"] == "expired"
                    and entries[target].get("retiredAt")
                    and entries[target].get("retiredBy") == actor.id,
                    "review_knowledge_retirement")
        if item["kind"] == "knowledge" and action == "resolved":
            require(target in entries and entries[target]["status"] != "in_review", "review_knowledge_pending")


def _check_learning_handoff(room, old, entries, prior_entries, item, evidence):
    target_id = item["targetId"]
    target_version = item.get("targetVersion")
    before = old["brand"].get("playbookConfig")
    require(room["brand"].get("playbookConfig") == before, "invalid_learning_handoff")
    if evidence["source"] == "outcome_stage":
        proposal = room.get("playbookProposal") or {}
        config = proposal.get("config") or {}
        question = config.get("gapQuestions", {}).get(evidence["gap"])
        previous = (before or {}).get("gapQuestions", {}).get(
            evidence["gap"], default_gap_questions(evidence["base"]).get(evidence["gap"]))
        require(not old.get("playbookProposal") and proposal.get("id") == target_id
                and config.get("version") == target_version
                and question and question != previous, "invalid_learning_handoff")
        if before:
            untouched = {key: value for key, value in normalize_body(config, evidence["base"]).items()
                         if key != "gapQuestions"}
            baseline = normalize_body(before, evidence["base"])
            other_questions = {**config.get("gapQuestions", {}), evidence["gap"]: previous}
            require(untouched == {key: value for key, value in baseline.items() if key != "gapQuestions"}
                    and other_questions == baseline["gapQuestions"], "invalid_learning_handoff")
        return
    entry = entries.get(target_id)
    require(entry and target_id not in prior_entries and entry["version"] == target_version == 1
            and entry["status"] == "in_review" and entry["role"] == evidence["role"]
            and entry.get("language") == evidence.get("language"), "invalid_learning_handoff")
    source_id = evidence.get("sourceId")
    if not source_id:
        require(not entry.get("variantGroupId"), "invalid_learning_handoff")
        return
    source = entries.get(source_id) or {}
    original = prior_entries[source_id]
    require(source.get("status") == "approved" and source.get("version") == evidence["sourceVersion"]
            and source.get("variantGroupId") and source["variantGroupId"] == entry.get("variantGroupId")
            and source.get("body") == original["body"] and source.get("title") == original["title"]
            and source.get("role") == original["role"] and source.get("sensitive") == original["sensitive"]
            and entry.get("title") == source.get("title") and entry.get("body") == source.get("body")
            and entry.get("variantGroupVersion") == source.get("variantGroupVersion")
            and (not source["sensitive"] or entry["sensitive"]), "invalid_learning_handoff")


def _check_knowledge_entries(room, old, write, brand, actor, importing=False):
    before = index(old.get("knowledgeEntries", []))
    after = index(room.get("knowledgeEntries", []))
    if before == after:
        return
    require(write and room["enabled"], "knowledge_access")
    for key, entry in after.items():
        if key in before and entry == before[key]:
            continue
        link_only = False
        if entry.get("suggestedFrom"):
            require(entry["suggestedFrom"] in {thread["id"] for thread in room.get("threads", [])},
                    "knowledge_source")
            if key not in before and not importing:
                require(entry["status"] == "in_review", "knowledge_suggestion_review")
        approved = entry["status"] == "approved"
        retired = entry["status"] == "expired" and bool(entry.get("retiredAt"))
        if key not in before and not importing and entry.get("sourceKnowledgeId"):
            require(entry["status"] in {"draft", "in_review"}, "knowledge_import_review_required")
        if not importing and getattr(actor, "workspace_id", None):
            prior = before.get(key)
            source_changed = False
            link_changed = False
            metadata_only = False
            if prior is not None:
                variant_fields = ("variantGroupId", "language", "variantGroupVersion")
                changed_fields = {field for field in set(prior) | set(entry)
                                  if entry.get(field) != prior.get(field)}
                content_edited = any(entry.get(field) != prior.get(field)
                                     for field in ("title", "body", "role", "sensitive", "suggestedFrom"))
                link_changed = any(entry.get(field) != prior.get(field) for field in variant_fields)
                require(all(entry.get(field) == prior.get(field)
                            for field in ("sourceBrandId", "sourceBrandName", "sourceKnowledgeId")),
                        "knowledge_provenance_immutable")
                prior_history = prior.get("sourceHistory") or []
                entry_history = entry.get("sourceHistory") or []
                require(entry_history[:len(prior_history)] == prior_history,
                        "knowledge_source_history_immutable")
                require(len(entry_history) <= len(prior_history) + 1,
                        "knowledge_source_history_immutable")
                source_changed = (
                    entry.get("sourceKnowledgeVersion") != prior.get("sourceKnowledgeVersion")
                    or entry.get("importedAt") != prior.get("importedAt")
                    or entry_history != prior_history
                )
                if source_changed:
                    require(entry["status"] == "draft" and entry.get("approvedBy") is None
                            and entry.get("approvedAt") is None and not entry.get("retiredAt")
                            and not entry.get("retiredBy")
                            and not entry.get("supersededByKnowledgeId"),
                            "knowledge_source_update_requires_draft")
                    require(len(entry_history) == len(prior_history) + 1,
                            "knowledge_source_history_immutable")
                if prior.get("retiredAt") and entry.get("retiredAt") != prior.get("retiredAt"):
                    require(entry["status"] == "draft" and not entry.get("retiredAt")
                            and not entry.get("retiredBy")
                            and not entry.get("supersededByKnowledgeId"), "knowledge_history_immutable")
                if prior.get("variantGroupId"):
                    require(entry.get("variantGroupId") == prior.get("variantGroupId")
                            and entry.get("language") == prior.get("language"),
                            "knowledge_variant_identity_immutable")
                    require((entry.get("variantGroupVersion") or 0)
                            >= (prior.get("variantGroupVersion") or 1),
                            "knowledge_variant_version")
                link_only = (
                    not source_changed and not content_edited and link_changed
                    and changed_fields <= {"version", *variant_fields}
                )
                metadata_only = (link_only and prior.get("status") == "approved"
                                 and entry.get("status") == "approved")
                edited = source_changed or content_edited
            else:
                edited = True
            entry["authorId"] = actor.id if edited else (prior["authorId"] if prior else actor.id)
            if approved:
                if metadata_only:
                    require(entry.get("approvedBy") == prior.get("approvedBy")
                            and entry.get("approvedAt") == prior.get("approvedAt"),
                            "knowledge_approval_history")
                else:
                    allowed_prior = (prior is not None and not edited
                                     and (prior["status"] == "in_review"
                                          or (prior["status"] == "draft"
                                              and prior.get("sourceKnowledgeId"))))
                    require(not prior or allowed_prior, "knowledge_approval_changed")
                    entry["approvedBy"] = actor.id
                    entry["approvedAt"] = _published_at()
            if retired:
                require(prior is not None and prior.get("status") == "approved"
                        and not prior.get("retiredAt"), "knowledge_retirement_requires_approved")
                require(not edited, "knowledge_retirement_content")
                require(entry.get("approvedBy") == prior.get("approvedBy")
                        and entry.get("approvedAt") == prior.get("approvedAt"),
                        "knowledge_approval_history")
                entry["retiredBy"] = actor.id
                entry["retiredAt"] = _published_at()
                replacement_id = entry.get("supersededByKnowledgeId")
                if replacement_id:
                    replacement = after.get(replacement_id)
                    require(replacement_id != key and replacement is not None
                            and replacement.get("status") == "approved"
                            and not replacement.get("retiredAt")
                            and (not replacement.get("reviewBy")
                                 or replacement["reviewBy"] >= date.today().isoformat()),
                            "knowledge_retirement_replacement")
        keep_approval = approved or (retired and entry.get("approvedBy") is not None)
        require((entry.get("approvedBy") is not None and entry.get("approvedAt")) if keep_approval
                else (entry.get("approvedBy") is None and entry.get("approvedAt") is None), "invalid_knowledge_approval")
        if entry.get("retiredAt") or entry.get("retiredBy") or entry.get("supersededByKnowledgeId"):
            require(entry["status"] == "expired" and entry.get("retiredAt") and entry.get("retiredBy"),
                    "invalid_knowledge_retirement")
        if approved and brand.get("approvalPolicy") == "separate_reviewer" and entry.get("sensitive"):
            require(entry["approvedBy"] != entry["authorId"], "separate_reviewer_required")
        if key in before:
            if link_only:
                require(entry["version"] == before[key]["version"], "knowledge_version")
            else:
                require(entry["version"] == before[key]["version"] + 1, "knowledge_version")
    if not importing:
        groups = {}
        for entry in after.values():
            group = entry.get("variantGroupId")
            if not group:
                continue
            require(entry.get("language") in {"en", "zh"}, "knowledge_variant_language")
            require(isinstance(entry.get("variantGroupVersion"), int)
                    and entry["variantGroupVersion"] >= 1, "knowledge_variant_version")
            if entry.get("status") != "expired":
                groups.setdefault(group, []).append(entry)
        for entries in groups.values():
            languages = [entry["language"] for entry in entries]
            require(len(languages) == len(set(languages)), "knowledge_variant_duplicate_language")


def _check_knowledge_reuse(data, visible):
    """Cross-brand promotion is always a pending target-brand draft with visible provenance."""
    today = date.today().isoformat()
    prior_rooms = {room["brand"]["id"]: room for room in (visible or {}).get("rooms", [])}
    provenance_fields = ("sourceBrandId", "sourceBrandName", "sourceKnowledgeId",
                         "sourceKnowledgeVersion", "importedAt")
    for room in data["rooms"]:
        target_brand = room["brand"]["id"]
        prior_entries = index(prior_rooms.get(target_brand, {}).get("knowledgeEntries", []))
        entries = index(room.get("knowledgeEntries", []))
        active_sources = {}
        for key, entry in entries.items():
            if entry.get("sourceKnowledgeId") and entry.get("status") != "expired":
                identity = (entry.get("sourceBrandId"), entry.get("sourceKnowledgeId"))
                active_sources.setdefault(identity, set()).add(key)
        for key, entry in entries.items():
            prior = prior_entries.get(key)
            changed_copy = prior is None
            if prior is not None:
                require(all(entry.get(field) == prior.get(field)
                            for field in ("sourceBrandId", "sourceBrandName", "sourceKnowledgeId")),
                        "knowledge_provenance_immutable")
                prior_history = prior.get("sourceHistory") or []
                entry_history = entry.get("sourceHistory") or []
                require(entry_history[:len(prior_history)] == prior_history,
                        "knowledge_source_history_immutable")
                changed_copy = (
                    entry.get("sourceKnowledgeVersion") != prior.get("sourceKnowledgeVersion")
                    or entry.get("importedAt") != prior.get("importedAt")
                    or entry_history != prior_history
                )
                if changed_copy:
                    require(entry["status"] == "draft" and entry.get("approvedBy") is None
                            and entry.get("approvedAt") is None and not entry.get("retiredAt")
                            and not entry.get("retiredBy")
                            and not entry.get("supersededByKnowledgeId"),
                            "knowledge_source_update_requires_draft")
                    require(all(entry.get(field) is not None for field in provenance_fields),
                            "knowledge_source_required")
                    source_room = prior_rooms.get(entry["sourceBrandId"])
                    require(source_room is not None, "knowledge_source_access")
                    source_entries = index(source_room.get("knowledgeEntries", []))
                    source = source_entries.get(entry["sourceKnowledgeId"])
                    require(source is not None and source.get("status") == "approved"
                            and not source.get("retiredAt")
                            and source.get("version") == entry["sourceKnowledgeVersion"],
                            "knowledge_source_changed")
                    require((not source.get("reviewBy") or source["reviewBy"] >= today),
                            "knowledge_source_expired")
                    require(type(prior.get("sourceKnowledgeVersion")) is int
                            and source["version"] > prior["sourceKnowledgeVersion"],
                            "knowledge_source_version_forward")
                    require(entry.get("sourceBrandName") == source_room["brand"]["name"],
                            "knowledge_source_brand")
                    require(entry.get("title") == source.get("title")
                            and entry.get("body") == source.get("body")
                            and entry.get("role") == source.get("role")
                            and bool(entry.get("sensitive")) == bool(source.get("sensitive")),
                            "knowledge_source_copy")
                    require(len(entry_history) == len(prior_history) + 1,
                            "knowledge_source_history_immutable")
                    snapshot = entry_history[-1]
                    allowed = {
                        "sourceBrandId": prior.get("sourceBrandId"),
                        "sourceBrandName": prior.get("sourceBrandName"),
                        "sourceKnowledgeId": prior.get("sourceKnowledgeId"),
                        "sourceKnowledgeVersion": prior.get("sourceKnowledgeVersion"),
                        "importedAt": prior.get("importedAt"),
                        "targetVersion": prior.get("version"),
                        "approvedBy": prior.get("approvedBy"),
                        "approvedAt": prior.get("approvedAt"),
                    }
                    require(all(snapshot.get(field) == value for field, value in allowed.items()),
                            "knowledge_source_history_immutable")
                    stamp = entry.get("importedAt")
                    require(isinstance(stamp, str) and bool(stamp.strip())
                            and snapshot.get("replacedAt") == stamp,
                            "knowledge_source_history_immutable")
            else:
                if not any(entry.get(field) is not None for field in provenance_fields):
                    continue
                require(entry["status"] in {"draft", "in_review"}, "knowledge_import_review_required")
                require(all(entry.get(field) is not None for field in provenance_fields),
                        "knowledge_source_required")
                require(not (entry.get("sourceHistory") or []),
                        "knowledge_source_history_immutable")
                require(entry["sourceBrandId"] != target_brand, "knowledge_source_self")
                source_room = prior_rooms.get(entry["sourceBrandId"])
                require(source_room is not None, "knowledge_source_access")
                source_entries = index(source_room.get("knowledgeEntries", []))
                source = source_entries.get(entry["sourceKnowledgeId"])
                require(source is not None and source.get("status") == "approved"
                        and not source.get("retiredAt")
                        and source.get("version") == entry["sourceKnowledgeVersion"],
                        "knowledge_source_changed")
                require((not source.get("reviewBy") or source["reviewBy"] >= today),
                        "knowledge_source_expired")
                require(entry.get("sourceBrandName") == source_room["brand"]["name"],
                        "knowledge_source_brand")
                require(entry.get("title") == source.get("title")
                        and entry.get("body") == source.get("body")
                        and entry.get("role") == source.get("role")
                        and bool(entry.get("sensitive")) == bool(source.get("sensitive")),
                        "knowledge_source_copy")
            if changed_copy and entry.get("sourceKnowledgeId") and entry.get("status") != "expired":
                identity = (entry.get("sourceBrandId"), entry.get("sourceKnowledgeId"))
                require(active_sources.get(identity) == {key}, "knowledge_duplicate_import")


def _check_mailbox(room, old, eligible, write):
    contacts=index(room.get("buyerContacts",[]),"buyerId")
    require(len({contact["email"].lower() for contact in contacts.values()})==len(contacts),"duplicate_contact")
    for contact in contacts.values():
        buyer=eligible.get(contact["buyerId"],{})
        require(buyer.get("eligibility")=="accepted" and not buyer.get("unclassified")
                and buyer.get("version")==contact["buyerVersion"],"buyer_changed")
    prior_contacts=index(old.get("buyerContacts",[]),"buyerId")
    if contacts!=prior_contacts:
        require(write and room["enabled"],"mailbox_access")
    prior=index(old.get("mailboxItems",[]))
    confirmed=set()
    for key,item in index(room.get("mailboxItems",[])).items():
        require(("outreachId" in item) == (item["state"] == "recorded"), "invalid_mailbox_outcome")
        if item.get("outreachId"):
            require(item["outreachId"] not in confirmed, "duplicate_mailbox_outcome")
            confirmed.add(item["outreachId"])
        if prior.get(key,{}).get("state") == "recorded":
            require(item == prior[key], "immutable_history")
            continue
        buyer_id=item.get("buyerId")
        if buyer_id:
            buyer=eligible.get(buyer_id,{})
            contact=contacts.get(buyer_id,{})
            require(buyer.get("eligibility")=="accepted" and buyer.get("version")==contact.get("buyerVersion")
                    and contact.get("email")==item["sender"],"mailbox_sender")
        if item["state"] == "recorded":
            _check_mailbox_outcome(room, old, item, prior.get(key, {}))
    current=index(room.get("mailboxItems",[]))
    require(len({(item["threadId"],item.get("messageId")) for item in current.values()}) == len(current),
            "duplicate_mail")
    if current!=prior:
        require(write and room["enabled"] and prior.keys()<=current.keys(),"mailbox_access")
        for key,item in current.items():
            if key in prior:
                require(all(item.get(field)==prior[key].get(field) for field in
                            ("threadId","messageId","sender","senderName","subject","receivedAt")),"immutable_history")


def _check_mailbox_outcome(room, old, item, previous):
    from .opportunities import _current
    require(item.get("messageId") and item.get("buyerId") and previous.get("state")=="review"
            and previous.get("buyerId")==item["buyerId"], "mailbox_sender")
    attempt = index(old.get("followups", [])).get(item["outreachId"])
    require(attempt and attempt.get("channel")=="email" and attempt.get("result") in ("sent","no_response"),
            "mailbox_outreach")
    deal = index(room.get("opportunities", [])).get(attempt["dealId"])
    update = _current(deal) if deal else None
    require(update and deal["buyerId"]==item["buyerId"] and update["id"]==attempt["eventId"]
            and update["stage"] not in ("won","lost"), "mailbox_opportunity")
    latest = next((record for record in reversed(room.get("followups", []))
                   if record["dealId"] == deal["id"] and record.get("result")), None)
    require(latest==attempt, "mailbox_outreach")
    try:
        sent = datetime.fromisoformat(attempt["date"])
        received = datetime.fromisoformat(item["receivedAt"])
        require(sent.tzinfo and received.tzinfo and sent < received, "mailbox_timing")
    except ValueError:
        require(False, "mailbox_timing")


def _is_owner(actor):
    if getattr(actor, "workspace_id", None):
        return getattr(actor, "role", None) == "operator" and getattr(actor, "workspace_role", None) == "owner"
    return getattr(actor, "role", None) == "operator"


def _publisher_id(actor):
    value = str(getattr(actor, "id", ""))
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,126}", value) is not None, "invalid_publisher")
    return value


def _published_at():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _check_copy(value, code):
    require(isinstance(value, dict), code)
    for lang in ("en", "zh"):
        text = value.get(lang)
        require(isinstance(text, str) and bool(text.strip()) and "\n" not in text and "\r" not in text
                and "\x00" not in text, code)


def _check_template(text, code):
    require(isinstance(text, str) and bool(text.strip()), code)
    stripped = re.sub(r"\{opportunity\}", "", text)
    require("{" not in stripped and "}" not in stripped, code)


def _check_playbook_body(entry, base):
    require(base in BASES, "invalid_playbook")
    require(entry.get("base") == base, "playbook_base_requires_publish")
    require(bool(str(entry.get("name", "")).strip()) and "\n" not in str(entry.get("name", "")),
            "invalid_playbook")
    require(bool(str(entry.get("summary", "")).strip()), "invalid_playbook")
    visible = list(entry.get("visibleStages") or [])
    require(len(visible) == len(set(visible)) and len(visible) >= 2, "invalid_playbook_stages")
    require(set(visible) <= set(STAGES), "invalid_playbook_stages")
    require(visible == [stage for stage in STAGES if stage in set(visible)], "invalid_playbook_stages")
    require({"identified", "won", "lost"} <= set(visible), "invalid_playbook_stages")
    labels = entry.get("stageLabels") or {}
    require(set(labels) <= set(visible), "invalid_playbook_stages")
    for value in labels.values():
        _check_copy(value, "invalid_playbook_labels")
    gaps_by_stage = entry.get("stageGaps") or {}
    require(set(gaps_by_stage) <= set(visible), "invalid_playbook_gaps")
    allowed = set(allowed_gaps(base))
    for stage, gaps in gaps_by_stage.items():
        require(len(gaps) == len(set(gaps)) and set(gaps) <= allowed, "invalid_playbook_gaps")
        require(stage not in CLOSED_STAGES or not gaps, "invalid_playbook_gaps")
    for field in ("gapQuestions", "gapActions"):
        values = entry.get(field) or {}
        require(set(values) <= allowed, "invalid_playbook_gaps")
        for value in values.values():
            _check_copy(value, "invalid_playbook_copy")
    cadence = list(entry.get("cadence") or [])
    require(len(cadence) == 4, "invalid_playbook_cadence")
    for index, step in enumerate(cadence):
        require(step.get("step") == index + 1 and step.get("channel") == "email", "invalid_playbook_cadence")
        after = step.get("afterDays")
        require(type(after) is int and 0 <= after <= 30 and (index == 0 or after >= 1),
                "invalid_playbook_cadence")
        _check_copy(step.get("goal"), "invalid_playbook_cadence")
        _check_copy(step.get("question"), "invalid_playbook_cadence")
        variants = step.get("stageCopy") or []
        require(isinstance(variants, list) and len(variants) <= 4, "invalid_playbook_cadence")
        seen_variants = set()
        for variant in variants:
            require(isinstance(variant, dict), "invalid_playbook_cadence")
            stage = variant.get("stage")
            require(stage in visible and stage not in CLOSED_STAGES and stage not in seen_variants,
                    "invalid_playbook_cadence")
            seen_variants.add(stage)
            _check_copy(variant.get("goal"), "invalid_playbook_cadence")
            _check_copy(variant.get("question"), "invalid_playbook_cadence")
    stops = entry.get("cadenceStops") or []
    require(isinstance(stops, list) and len(stops) <= 8 and len(stops) == len(set(stops)),
            "invalid_playbook_stops")
    require(set(stops) <= set(visible) and not (set(stops) & {"identified", "won", "lost"}),
            "invalid_playbook_stops")
    templates = entry.get("templates")
    if templates is not None:
        require(isinstance(templates, dict), "invalid_playbook_template")
        for kind in ("followup", "objection"):
            message = templates.get(kind)
            require(isinstance(message, dict), "invalid_playbook_template")
            for field in ("subject", "opening"):
                copy = message.get(field)
                _check_copy(copy, "invalid_playbook_template")
                for lang in ("en", "zh"):
                    _check_template(copy[lang], "invalid_playbook_template")
    return normalize_body(entry, base)


def _check_playbook_entry(entry, base, *, require_publisher=True):
    body = _check_playbook_body(entry, base)
    if require_publisher:
        require(bool(str(entry.get("publishedBy", "")).strip())
                and bool(str(entry.get("publishedAt", "")).strip()), "invalid_playbook_publisher")
    return {
        **body,
        "version": entry.get("version", 1),
        "publishedBy": entry.get("publishedBy", ""),
        "publishedAt": entry.get("publishedAt", ""),
    }


def _check_playbook_template_entry(entry, base, *, require_creator=True):
    body = _check_playbook_body(entry, base)
    if require_creator:
        require(bool(str(entry.get("createdBy", "")).strip())
                and bool(str(entry.get("createdAt", "")).strip()), "invalid_playbook_template_creator")
    return {
        "id": entry.get("id"),
        **body,
        "createdBy": entry.get("createdBy", ""),
        "createdAt": entry.get("createdAt", ""),
    }


def _same_playbook(left, right):
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    base_left = left.get("base") or "wholesale"
    base_right = right.get("base") or "wholesale"
    if base_left != base_right:
        return False
    body_left = normalize_config(left, base_left)
    body_right = normalize_config(right, base_right)
    for body in (body_left, body_right):
        body.pop("publishedBy", None)
        body.pop("publishedAt", None)
    return body_left == body_right


def _same_proposal(left, right):
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    return (left.get("id") == right.get("id")
            and left.get("baseVersion") == right.get("baseVersion")
            and left.get("note") == right.get("note")
            and _same_playbook(left.get("config"), right.get("config")))


def _same_template(left, right):
    if not isinstance(left, dict) or not isinstance(right, dict):
        return False
    return (left.get("id") == right.get("id")
            and _same_playbook(left, right))


def _check_playbook(room, old, actor, importing=False):
    brand = room["brand"]
    old_brand = old.get("brand") or {}
    old_active = old_brand.get("playbookConfig")
    old_history = list(old.get("playbookHistory") or [])
    old_proposal = old.get("playbookProposal")
    new_active = brand.get("playbookConfig")
    new_history = list(room.get("playbookHistory") or [])
    new_proposal = room.get("playbookProposal")
    base = brand.get("playbook") or "wholesale"
    require(base in BASES, "invalid_playbook")
    if importing:
        new_proposal = None
    if (not importing and old_active is None and not old_history and old_proposal is None
            and new_active is None and not new_history and new_proposal is None):
        return

    first_version = None
    active_before = old_active.get("version") if isinstance(old_active, dict) else None
    active_after = new_active.get("version") if isinstance(new_active, dict) else None
    version_added = False

    if old_history:
        require(len(new_history) >= len(old_history), "playbook_history_immutable")
        require(len(new_history) <= len(old_history) + 1, "playbook_history_immutable")
        require(all(_same_playbook(left, right)
                    for left, right in zip(new_history[:len(old_history)], old_history)),
                "playbook_history_immutable")
        canonical_history = list(old_history)
        if len(new_history) > len(old_history):
            version_added = True
            require(_is_owner(actor), "playbook_owner")
            require(len(old_history) < 20, "playbook_history_limit")
            expected = max(int(item.get("version", 0)) for item in old_history) + 1
            candidate = new_history[-1]
            require(candidate.get("version") == expected, "playbook_version")
            require(_same_playbook(new_active, candidate), "playbook_active_unknown")
            if old_proposal and not importing and _same_playbook(old_proposal.get("config") or {}, candidate):
                require(old_proposal.get("baseVersion") == active_before, "playbook_proposal_stale")
            normalized = _check_playbook_entry(candidate, base, require_publisher=False)
            normalized["version"] = expected
            if not importing:
                normalized["publishedBy"] = _publisher_id(actor)
                normalized["publishedAt"] = _published_at()
            canonical_history.append(normalized)
            new_active = normalized
        else:
            require(new_active is not None, "playbook_active_required")
            matches = [entry for entry in old_history if _same_playbook(new_active, entry)]
            require(len(matches) == 1, "playbook_active_unknown")
            canonical = matches[0]
            if not _same_playbook(canonical, old_active):
                require(_is_owner(actor), "playbook_owner")
            require(base == canonical.get("base"), "playbook_base_requires_publish")
            new_active = canonical
        new_history = canonical_history
    elif new_history:
        if importing:
            require(len(new_history) <= 20, "playbook_history_limit")
            normalized_history = []
            for index, candidate in enumerate(new_history):
                normalized = _check_playbook_entry(candidate, candidate.get("base"), require_publisher=True)
                require(normalized.get("version") == index + 1, "playbook_version")
                normalized_history.append(normalized)
            new_history = normalized_history
            require(new_active is not None, "playbook_active_required")
            normalized_active = _check_playbook_entry(new_active, new_active.get("base"), require_publisher=True)
            matches = [entry for entry in new_history if _same_playbook(normalized_active, entry)]
            require(len(matches) == 1, "playbook_active_unknown")
            require(base == matches[0].get("base"), "playbook_base_requires_publish")
            new_active = matches[0]
        else:
            version_added = True
            require(_is_owner(actor), "playbook_owner")
            require(len(new_history) == 1 and new_history[0].get("version") == 1, "playbook_version")
            candidate = new_history[0]
            require(_same_playbook(new_active, candidate), "playbook_active_unknown")
            if old_proposal and not importing and _same_playbook(old_proposal.get("config") or {}, candidate):
                require(old_proposal.get("baseVersion") == active_before, "playbook_proposal_stale")
            normalized = _check_playbook_entry(candidate, base, require_publisher=False)
            normalized["version"] = 1
            normalized["publishedBy"] = _publisher_id(actor)
            normalized["publishedAt"] = _published_at()
            new_history = [normalized]
            new_active = normalized
    else:
        require(old_active is None and not old_history, "playbook_history_immutable")
        require(new_active is None, "playbook_active_required")

    active_after = new_active.get("version") if isinstance(new_active, dict) else None
    if importing:
        room.pop("playbookProposal", None)
        new_proposal = None
    elif version_added:
        # A publication either approves the single pending proposal or supersedes it.
        require(new_proposal is None, "playbook_proposal_state")
        room.pop("playbookProposal", None)
    else:
        if old_proposal is not None and new_proposal is not None and _same_proposal(old_proposal, new_proposal):
            room["playbookProposal"] = old_proposal
        elif new_proposal is None:
            if old_proposal is not None:
                require(may_write(actor) and (_is_owner(actor) or old_proposal.get("authorId") == actor.id),
                        "playbook_proposal_access")
            room.pop("playbookProposal", None)
        else:
            require(may_write(actor), "playbook_proposal_access")
            if old_proposal is not None and not _is_owner(actor) and old_proposal.get("authorId") != actor.id:
                require(False, "playbook_proposal_access")
            require(new_proposal.get("baseVersion") == active_after, "playbook_proposal_stale")
            expected = (max(int(item.get("version", 0)) for item in new_history) + 1) if new_history else 1
            config = new_proposal.get("config") or {}
            require(config.get("base") == base, "playbook_base_requires_publish")
            require(config.get("version") == expected, "playbook_version")
            body = _check_playbook_body(config, base)
            note = new_proposal.get("note")
            if isinstance(note, str):
                note = note.strip() or None
            author_name = str(getattr(actor, "name", "") or "")[:240] or None
            room["playbookProposal"] = {
                "id": new_proposal.get("id"),
                "baseVersion": new_proposal.get("baseVersion"),
                "config": {
                    **body,
                    "version": expected,
                    "publishedBy": _publisher_id(actor),
                    "publishedAt": _published_at(),
                },
                "authorId": _publisher_id(actor),
                "authorName": author_name,
                "createdAt": _published_at(),
                "note": note,
            }

    room["playbookHistory"] = new_history
    if new_active is None:
        brand.pop("playbookConfig", None)
    else:
        brand["playbookConfig"] = new_active


def _check_room(room,old,project,write,actor=None,importing=False):
    brand=room["brand"]["id"]
    require(brand not in PROJECT_IDS or project is not None)
    if project:
        require(room["brand"]["project"]==project["brand"]["project"],"project_mapping")
    _preferences(room["memories"],"brand")
    if not write:
        require(room["manual"]==old.get("manual",[]) and room["saved"]==old.get("saved",[]))
        require(room["drafts"]==old.get("drafts",[]))
        require(room.get("documents",[])==old.get("documents",[]))
        if old.get("brand") is not None:
            require(room["brand"]==old["brand"],"brand_access")
    for record in room["manual"]:
        require(re.fullmatch("[a-f0-9-]{36}",record["id"]) is not None,"manual_id")
        if record.get("eligibility")=="accepted":
            require(type(record.get("version")) is int and record["version"]>=1,"manual_version")
    index(room.get("documents",[]))
    for document in room.get("documents",[]):
        index(document["chunks"])
    _check_playbook(room, old, actor, importing=importing)
    eligible=index((project or {}).get("buyers",[])+room["manual"])
    _check_opportunities(room,old,eligible,write,importing=importing)
    _check_followups(room,old,write)
    _check_cadence_events(room,old,write)
    _check_knowledge_entries(room,old,write,room["brand"],actor,importing=importing)
    _check_review_decisions(room,old,write,actor,importing)
    _check_mailbox(room,old,eligible,write)
    previous_notes=index(old.get("buyerNotes",[]),"buyerId")
    notes=index(room.get("buyerNotes",[]),"buyerId")
    if notes!=previous_notes:
        require(write and room["enabled"],"memory_disabled")
    def check_note(note):
        buyer=eligible.get(note["buyerId"],{})
        require(note["brandId"]==brand and buyer.get("eligibility")=="accepted"
                and buyer.get("version")==note["buyerVersion"] and not buyer.get("unclassified")
                and len(set(note["topics"]))==len(note["topics"]),"buyer_changed")
    for note in notes.values():
        check_note(note)
    previous_briefs=index(old.get("proposalBriefs") or [],"id")
    briefs=index(room.get("proposalBriefs") or [],"id")
    require(set(previous_briefs)<=set(briefs),"immutable_history")
    for ident,brief in briefs.items():
        buyer=eligible.get(brief["buyerId"],{})
        require(write and brief["brandId"]==brand and buyer.get("eligibility")=="accepted"
                and buyer.get("version")==brief["buyerVersion"] and not buyer.get("unclassified"),"proposal_brief_invalid")
        if brief.get("dealId"):
            deal=next((item for item in room.get("opportunities",[]) if item["id"]==brief["dealId"]),None)
            require(bool(deal and deal.get("brandId")==brand and deal.get("buyerId")==brief["buyerId"]
                         and deal.get("buyerVersion")==brief["buyerVersion"]),"proposal_brief_invalid")
        if ident in previous_briefs:
            require(brief==previous_briefs[ident],"immutable_history")
    source=(project or {}).get("source")
    ids=set(eligible)
    threads=index(room["threads"])
    require("active" not in room or room["active"] in threads)
    prev=index(old.get("threads",[]))
    if "fresh" in room:
        fresh=room["fresh"]
        require(not fresh.get("meeting") and not fresh.get("previousMeetings"))
        require(fresh["id"] not in threads and fresh["stage"]=="home" and not fresh["log"] and not _work(fresh))
        threads[fresh["id"]]=fresh
    for ident,t in threads.items():
        stored=index(t.get("previousMeetings",[]),"buyerId")
        require(write or t.get("previousMeetings",[])==prev.get(ident,{}).get("previousMeetings",[]))
        for note in stored.values():
            check_note(note)
        if t.get("meeting"):
            require(t["meeting"]["buyerId"] not in stored)
            check_note(t["meeting"])
            require(write or t["meeting"]==prev.get(ident,{}).get("meeting"))
        used,file_needed=_dependencies(t)
        require(used<=ids and (not file_needed or source))
        require(len(t["selected"])==len(set(t["selected"])))
        if t.get("proposal"):
            _preference(t["proposal"],"brand")
        if t.get("plan"):
            done=set()
            for step in t["plan"].get("assistant",t["plan"])["steps"]:
                require(step["id"] not in done and set(step["requires"])<=done,"invalid_plan")
                done.add(step["id"])
        if t["stage"]=="draft":
            require(t.get("working") and t["working"]["buyerId"]==t.get("activeId"),"recipient_mismatch")
        former=_work(prev[ident]) if ident in prev else []
        for draft in _work(t):
            _check_draft(draft,brand,eligible,source,write,former+old.get("drafts",[]))
    for saved in room["saved"]:
        require(saved["threadId"] in threads and set(saved["ids"])<=ids)
    prior=index(old.get("drafts",[]))
    saved=index(room["drafts"])
    require(all(saved.get(k)==v for k,v in prior.items()),"immutable_history")
    versions=set()
    for draft in room["drafts"]:
        require(draft.get("threadId") in threads and draft["version"]>0)
        key=(draft["buyerId"], draft["version"])
        require(key not in versions,"duplicate_revision")
        versions.add(key)
        _check_draft(draft,brand,eligible,source,write,list(prior.values()))


def _merge_hidden(data,old,visible):
    """Retain inaccessible histories on the server, even while unrelated work is edited."""
    if not old:
        return
    current={r["brand"]["id"]:r for r in data["rooms"]}
    seen={r["brand"]["id"]:r for r in (visible or {}).get("rooms",[])}
    for original in old["rooms"]:
        brand=original["brand"]["id"]
        if brand not in seen:
            data["rooms"].append(original)
            continue
        require(brand in current)
        target=current[brand]
        if original.get("opportunities"):
            visible_ids={d["id"] for d in seen[brand].get("opportunities",[])}
            hidden=[d for d in original["opportunities"] if d["id"] not in visible_ids]
            require(not {d["id"] for d in target.get("opportunities",[])}.intersection(d["id"] for d in hidden))
            if hidden:
                target.setdefault("opportunities",[]).extend(hidden)
        if original.get("followups"):
            visible_followups={x["id"] for x in seen[brand].get("followups",[])}
            retained=[x for x in original["followups"] if x["id"] not in visible_followups]
            require(not {x["id"] for x in target.get("followups",[])}.intersection(x["id"] for x in retained))
            if retained:
                target.setdefault("followups",[]).extend(retained)
        if original.get("cadenceEvents"):
            visible_events={x["id"] for x in seen[brand].get("cadenceEvents",[])}
            retained=[x for x in original["cadenceEvents"] if x["id"] not in visible_events]
            require(not {x["id"] for x in target.get("cadenceEvents",[])}.intersection(x["id"] for x in retained))
            if retained:
                target.setdefault("cadenceEvents",[]).extend(retained)
        for field,key in (("buyerContacts","buyerId"),("mailboxItems","id"),("documents","id")):
            if original.get(field):
                visible_ids={x[key] for x in seen[brand].get(field,[])}
                retained=[x for x in original[field] if x[key] not in visible_ids]
                require(not {x[key] for x in target.get(field,[])}.intersection(x[key] for x in retained))
                if retained:
                    target.setdefault(field,[]).extend(retained)
        if original.get("buyerNotes"):
            def note_key(x):
                return x["buyerId"],x["buyerVersion"]
            visible_buyers={note_key(x) for x in seen[brand].get("buyerNotes",[])}
            retained=[x for x in original["buyerNotes"] if note_key(x) not in visible_buyers]
            require(not {note_key(x) for x in target.get("buyerNotes",[])}.intersection(note_key(x) for x in retained))
            if retained:
                target.setdefault("buyerNotes",[]).extend(retained)
        for field,attr in (("threads","id"),("saved","threadId"),("drafts","id")):
            seen_ids={x[attr] for x in seen[brand][field]}
            hidden=[x for x in original[field] if x[attr] not in seen_ids]
            require(not {x[attr] for x in target[field]}.intersection(x[attr] for x in hidden))
            target[field].extend(hidden)


def _check_playbook_library(data, old, actor, importing=False):
    old_library = list((old or {}).get("playbookLibrary") or [])
    if "playbookLibrary" not in data:
        if old_library and not importing:
            data["playbookLibrary"] = old_library
        return
    new_library = list(data.get("playbookLibrary") or [])
    if importing:
        require(len(new_library) <= 50, "playbook_library_limit")
        normalized = []
        ids, names = set(), set()
        for item in new_library:
            template = _check_playbook_template_entry(item, item.get("base"), require_creator=True)
            require(template["id"] not in ids, "duplicate_playbook_template")
            ids.add(template["id"])
            label = template["name"].strip().casefold()
            require(label and label not in names, "duplicate_playbook_template")
            names.add(label)
            normalized.append(template)
        data["playbookLibrary"] = normalized
        return

    old_by_id = {item["id"]: item for item in old_library}
    require(len(new_library) <= 50, "playbook_library_limit")
    new_ids = [item.get("id") for item in new_library]
    require(len(set(new_ids)) == len(new_ids), "duplicate_playbook_template")
    required_order = [item for item in old_library if item["id"] in set(new_ids)]
    retained = [item for item in new_library if item.get("id") in old_by_id]
    added = [item for item in new_library if item.get("id") not in old_by_id]
    require(len(retained) == len(required_order)
            and all(_same_template(left, right) for left, right in zip(retained, required_order)),
            "playbook_library_immutable")
    require(all(_same_template(left, right) for left, right in
                zip(new_library[:len(required_order)], required_order)), "playbook_library_immutable")
    require(len(required_order) + len(added) == len(new_library), "playbook_library_order")
    deleted = [item for item in old_library if item["id"] not in set(new_ids)]
    if deleted:
        require(may_write(actor), "playbook_library_access")
        require(all(_is_owner(actor) or item.get("createdBy") == actor.id for item in deleted),
                "playbook_library_access")
    if added:
        require(may_write(actor), "playbook_library_access")
    names = {item["name"].strip().casefold() for item in required_order}
    canonical_added = []
    for item in added:
        normalized = _check_playbook_template_entry(item, item.get("base"), require_creator=False)
        label = normalized["name"].strip().casefold()
        require(label and label not in names, "duplicate_playbook_template")
        names.add(label)
        normalized["createdBy"] = _publisher_id(actor)
        normalized["createdAt"] = _published_at()
        canonical_added.append(normalized)
    data["playbookLibrary"] = required_order + canonical_added


def validate_change(actor,old,payload,*,importing=False):
    try:
        data=Archive.model_validate(payload).model_dump(exclude_none=True,exclude_unset=True)
    except ValidationError:
        raise HTTPException(422,"invalid_archive") from None
    projects={p["brand"]["id"]:p for p in projects_for(actor,data)}
    visible=read_view(actor,old)
    before={r["brand"]["id"]:r for r in (visible or {}).get("rooms",[])}
    _preferences(data.get("personal",[]),"workspace")
    seen=set()
    complete={r["brand"]["id"]:r for r in (old or {}).get("rooms",[])}
    for room in data["rooms"]:
        brand=room["brand"]["id"]
        require(brand not in seen and (brand in PROJECT_IDS or re.fullmatch("brand-[0-9-]{4,100}",brand)))
        seen.add(brand)
        room.pop("versionFloor",None)
        # The client projection is a hint only. Enforce the real sequence
        # here under the same per-owner lock as the workspace write.
        existing=complete.get(brand,{}).get("drafts",[])
        versions={}
        prior_ids=set()
        for item in existing:
            buyer=item["buyerId"]
            versions[buyer]=max(versions.get(buyer,0),item["version"])
            prior_ids.add(item["id"])
        for item in reversed(room["drafts"]):
            if item["id"] not in prior_ids:
                buyer=item["buyerId"]
                versions[buyer]=versions.get(buyer,0)+1
                require(item["version"]==versions[buyer],"revision_sequence")
        _check_room(room,before.get(brand,{}),projects.get(brand),may_write(actor),actor=actor,importing=importing)
    if not importing:
        _check_knowledge_reuse(data, visible)
    require(data["current"] in seen)
    _merge_hidden(data,old,visible)
    _check_playbook_library(data, old, actor, importing=importing)
    if getattr(actor, "workspace_id", None):
        index([thread for room in data["rooms"] for thread in room["threads"]])
    return data
