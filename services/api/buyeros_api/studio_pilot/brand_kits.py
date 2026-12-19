"""Portable brand kits: profile, playbook and approved non-sensitive knowledge only."""
from __future__ import annotations

from datetime import datetime, timezone
import re
import secrets
import uuid

from fastapi import FastAPI, HTTPException, Request
from pydantic import Field

from .domain import _check_playbook_body, read_view, require, validate_change
from .identity import require_actor
from .playbooks import BASES, default_playbook_body
from .records import may_write, require_member
from .schema import Brand, Key, KnowledgeEntry, PlaybookConfig, Strict
from .store import Store


KIT_FORMAT = "buyeros-brand-kit-v1"
PROFILE_FIELDS = (
    "name", "project", "market", "product", "positioning", "tone", "criteria", "exclusions",
    "packaging", "terminology", "glossary", "signature", "defaultLanguage", "bannedPhrases",
    "approvedClaims", "needsFirst", "playbook",
)
KNOWLEDGE_FIELDS = ("role", "title", "body", "owner", "reviewBy")
KNOWN_PLAYBOOK_FIELDS = (
    "base", "name", "summary", "visibleStages", "stageLabels", "stageGaps",
    "gapQuestions", "gapActions", "cadence", "cadenceStops", "templates",
)
_SECRET_KEYS = {
    "api_key", "apikey", "token", "tokens", "passphrase", "password", "secret", "secrets",
    "session", "sessions", "refresh_token", "access_token", "authorization", "credential",
    "credentials", "private_key",
}
_EXCLUDED_RECORD_KEYS = {
    "buyers", "manual", "opportunities", "threads", "drafts", "saved", "documents",
    "buyercontacts", "mailboxitems", "cadenceevents", "followups", "playbookproposal",
    "playbooklibrary", "discussions", "memories",
}
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_STAMP = re.compile(r"^\d{4}-\d{2}-\d{2}(?:T[0-9:.+-]+Z?)?$")


class BrandKitExport(Strict):
    brandId: Key
    includeKnowledge: bool = False


class BrandKitImport(Strict):
    expected: int = Field(ge=0)
    operation: Key
    kit: dict


def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _new_brand_id() -> str:
    return "brand-" + "-".join(str(secrets.randbits(32)) for _ in range(4))


def _scan_forbidden_keys(value, path: str = "") -> None:
    if isinstance(value, dict):
        for key, item in value.items():
            folded = key.casefold() if isinstance(key, str) else ""
            require(isinstance(key, str) and folded not in _SECRET_KEYS
                    and folded not in _EXCLUDED_RECORD_KEYS, "brand_kit_field")
            _scan_forbidden_keys(item, path + "/" + str(key))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            _scan_forbidden_keys(item, f"{path}/{index}")
    elif isinstance(value, str):
        require(not _CONTROL.search(value), "brand_kit_field")


def _approved_knowledge(room: dict, today: str) -> list[dict]:
    result = []
    for entry in room.get("knowledgeEntries") or []:
        if entry.get("status") != "approved" or entry.get("sensitive"):
            continue
        review_by = entry.get("reviewBy")
        if isinstance(review_by, str) and review_by and review_by < today:
            continue
        result.append({
            field: entry[field] for field in KNOWLEDGE_FIELDS if entry.get(field) is not None
        })
    return result[:100]


def build_brand_kit(archive: dict | None, brand_id: str, *, include_knowledge: bool = False) -> dict:
    room = next((item for item in (archive or {}).get("rooms", [])
                 if (item.get("brand") or {}).get("id") == brand_id), None)
    if room is None:
        raise HTTPException(404, "brand_not_found")
    brand = room["brand"]
    profile = {
        field: brand[field] for field in PROFILE_FIELDS
        if brand.get(field) is not None and brand.get(field) != ""
    }
    profile["playbook"] = profile.get("playbook") or "wholesale"
    active = brand.get("playbookConfig")
    if active:
        body = _check_playbook_body(active, active.get("base") or "wholesale")
    else:
        body = default_playbook_body(profile["playbook"])
        body["name"] = brand.get("name") or body["name"]
        body["summary"] = body.get("summary") or "Built-in starter"
    playbook = {field: body[field] for field in KNOWN_PLAYBOOK_FIELDS if field in body}
    knowledge = _approved_knowledge(room, _now()[:10]) if include_knowledge else []
    kit = {
        "format": KIT_FORMAT,
        "version": 1,
        "exportedAt": _now(),
        "profile": profile,
        "playbook": playbook,
        "knowledge": knowledge,
    }
    return validate_brand_kit(kit)


def validate_brand_kit(raw) -> dict:
    if not isinstance(raw, dict):
        raise HTTPException(422, "invalid_brand_kit")
    _scan_forbidden_keys(raw)
    require(set(raw) <= {"format", "version", "exportedAt", "profile", "playbook", "knowledge"},
            "brand_kit_field")
    require(raw.get("format") == KIT_FORMAT and raw.get("version") == 1, "invalid_brand_kit")
    exported_at = raw.get("exportedAt")
    if exported_at is not None:
        require(isinstance(exported_at, str) and 1 <= len(exported_at) <= 60
                and _STAMP.match(exported_at), "invalid_brand_kit")
    profile_raw = raw.get("profile")
    require(isinstance(profile_raw, dict) and set(profile_raw) <= set(PROFILE_FIELDS),
            "brand_kit_profile")
    profile = {field: profile_raw[field] for field in PROFILE_FIELDS if field in profile_raw}
    require(isinstance(profile.get("name"), str) and profile["name"].strip(), "brand_kit_profile")
    require("\n" not in profile["name"] and "\r" not in profile["name"], "brand_kit_profile")
    profile.setdefault("project", profile["name"] + " · Market development")
    for field in ("market", "product", "positioning", "tone", "criteria", "exclusions"):
        profile.setdefault(field, "")
    profile.setdefault("playbook", "wholesale")
    require(profile["playbook"] in BASES, "brand_kit_profile")
    candidate = Brand.model_validate({
        **profile,
        "id": "brand-00000000-0000-4000-8000-000000000001",
        "aiModel": "mimo-v2.6-flash",
        "aiBudgetUsd": 0,
    })
    profile = {field: getattr(candidate, field) for field in PROFILE_FIELDS
               if getattr(candidate, field) is not None}
    playbook_raw = raw.get("playbook")
    playbook = None
    if playbook_raw is not None:
        require(isinstance(playbook_raw, dict), "brand_kit_playbook")
        require(set(playbook_raw) <= set(KNOWN_PLAYBOOK_FIELDS), "brand_kit_playbook")
        base = playbook_raw.get("base")
        require(base in BASES and base == profile["playbook"], "brand_kit_base")
        config_data = {
            **playbook_raw,
            "version": 1,
            "publishedBy": "kit-export",
            "publishedAt": "kit-export",
        }
        config = PlaybookConfig.model_validate(config_data).model_dump()
        body = _check_playbook_body(config, base)
        playbook = {field: body[field] for field in KNOWN_PLAYBOOK_FIELDS if field in body}
    knowledge_raw = raw.get("knowledge", [])
    require(isinstance(knowledge_raw, list) and len(knowledge_raw) <= 100, "brand_kit_knowledge")
    knowledge = []
    seen = set()
    for item in knowledge_raw:
        require(isinstance(item, dict) and set(item) <= set(KNOWLEDGE_FIELDS),
                "brand_kit_knowledge")
        entry = {field: item[field] for field in KNOWLEDGE_FIELDS if field in item}
        title = entry.get("title")
        body = entry.get("body")
        require(isinstance(title, str) and title.strip() and len(title) <= 200,
                "brand_kit_knowledge")
        require(isinstance(body, str) and body.strip() and len(body) <= 4000,
                "brand_kit_knowledge")
        require(entry.get("role") in {"general", "profile", "offer", "proof", "objection", "template"},
                "brand_kit_knowledge")
        key = (entry["role"], title.strip(), body.strip())
        if key in seen:
            continue
        seen.add(key)
        if isinstance(entry.get("owner"), str):
            entry["owner"] = entry["owner"].strip()[:240] or None
        if isinstance(entry.get("reviewBy"), str):
            require(bool(_STAMP.match(entry["reviewBy"])), "brand_kit_knowledge")
            entry["reviewBy"] = entry["reviewBy"][:10]
        knowledge.append(entry)
    return {
        "format": KIT_FORMAT,
        "version": 1,
        "exportedAt": exported_at or _now(),
        "profile": profile,
        "playbook": playbook,
        "knowledge": knowledge,
    }


def room_from_brand_kit(kit: dict, *, actor_id: str, actor_name: str | None,
                        workspace_role: str | None, brand_id: str | None = None) -> dict:
    normalized = validate_brand_kit(kit)
    profile = dict(normalized["profile"])
    brand_id = brand_id or _new_brand_id()
    profile["id"] = brand_id
    profile["aiModel"] = "mimo-v2.6-flash"
    profile["aiBudgetUsd"] = 0
    profile["signature"] = profile.get("signature") or profile["name"]
    brand = Brand.model_validate(profile).model_dump(exclude_none=True, exclude_unset=True)
    room = {
        "brand": brand, "documents": [], "knowledgeEntries": [], "opportunities": [],
        "followups": [], "cadenceEvents": [], "buyerContacts": [], "mailboxItems": [],
        "buyerNotes": [], "enabled": True, "memories": [], "threads": [], "manual": [],
        "drafts": [], "saved": [],
    }
    now = _now()
    playbook_state = "builtin"
    if normalized.get("playbook"):
        body = normalized["playbook"]
        config = PlaybookConfig.model_validate({
            **body, "version": 1, "publishedBy": actor_id, "publishedAt": now,
        }).model_dump()
        if workspace_role in (None, "owner"):
            brand["playbook"] = config["base"]
            brand["playbookConfig"] = config
            room["playbookHistory"] = [config]
            playbook_state = "published"
        else:
            brand["playbook"] = config["base"]
            room["playbookProposal"] = {
                "id": str(uuid.uuid4()),
                "baseVersion": None,
                "config": config,
                "authorId": actor_id,
                "authorName": (actor_name or "")[:240] or None,
                "createdAt": now,
                "note": "Imported from brand kit",
            }
            playbook_state = "proposal"
    room["brand"] = brand
    for index, item in enumerate(normalized["knowledge"]):
        entry = KnowledgeEntry.model_validate({
            **item,
            "id": f"kit-{uuid.uuid4()}-{index}",
            "sensitive": False,
            "status": "approved",
            "version": 1,
            "authorId": actor_id,
            "approvedBy": actor_id,
            "approvedAt": now,
        }).model_dump(exclude_none=True)
        room["knowledgeEntries"].append(entry)
    return {"room": room, "brand": brand, "playbookState": playbook_state}


def install_brand_kits(app: FastAPI, store: Store):
    @app.post("/api/pilot/brand-kit/export")
    def brand_kit_export(request: Request, body: BrandKitExport):
        actor = require_actor(request, store)
        require_member(actor)
        with store.connect() as conn:
            row = store._load(conn, actor, lock=False)
            view = read_view(actor, row["archive"])
            kit = build_brand_kit(view, body.brandId, include_knowledge=body.includeKnowledge)
            if actor.workspace_id:
                store._audit(conn, actor.workspace_id, actor.id, "brand.kit_exported",
                             body.brandId, {
                                 "includeKnowledge": body.includeKnowledge,
                                 "knowledgeCount": len(kit["knowledge"]),
                                 "hasPlaybook": bool(kit["playbook"]),
                             })
        return {"kit": kit}

    @app.post("/api/pilot/brand-kit/import")
    def brand_kit_import(request: Request, body: BrandKitImport):
        actor = require_actor(request, store)
        require_member(actor)
        require(may_write(actor), "brand_kit_access")
        kit = validate_brand_kit(body.kit)
        with store.connect() as conn:
            row = store._load(conn, actor, lock=False)
            if row["revision"] != body.expected:
                raise HTTPException(409, "conflict")
            archive = row["archive"]
        brand_id = _new_brand_id()
        built = room_from_brand_kit(
            kit, actor_id=actor.id, actor_name=getattr(actor, "name", None),
            workspace_role=actor.workspace_role if actor.workspace_id else None,
            brand_id=brand_id,
        )
        room = built["room"]
        if archive is None:
            next_archive = {
                "version": 1, "current": brand_id, "rooms": [room], "lang": "en",
                "personal": [], "onboarding": {"mode": "clean", "profileConfirmed": True},
                "playbookLibrary": [],
            }
        else:
            next_archive = {
                **archive,
                "current": brand_id,
                "rooms": [*archive["rooms"], room],
            }
        audit = ("brand.kit_imported", brand_id, {
            "knowledgeCount": len(room["knowledgeEntries"]),
            "playbook": built["playbookState"],
        })
        store.write(
            actor, body.expected, body.operation, next_archive, validate_change,
            audit_event=audit,
        )
        revision, latest = store.read(actor)
        return {"revision": revision, "archive": read_view(actor, latest)}
