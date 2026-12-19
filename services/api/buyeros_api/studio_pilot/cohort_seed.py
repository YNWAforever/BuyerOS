"""Phase 26C — isolated local workspaces for the five-person pilot, verification and cleanup."""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import sys
import traceback
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import psycopg


SEED_FORMAT = "studio-pilot-cohort-seed-v1"
DEFAULT_PORT = 55222


def _buyer(buyer_id: str, name: str, channel: str, region: tuple[str, str],
           signal: tuple[str, str], question: tuple[str, str]) -> dict[str, Any]:
    return {
        "id": buyer_id,
        "name": name,
        "channel": channel,
        "region": {"en": region[0], "zh": region[1]},
        "signal": {"en": signal[0], "zh": signal[1]},
        "question": {"en": question[0], "zh": question[1]},
        "date": "2026-12-18",
        "eligibility": "accepted",
        "version": 1,
        "sample": False,
    }


SEED_PACKS: list[dict[str, Any]] = [
    {
        "id": "P01",
        "role": {"en": "Owner / reviewer", "zh": "擁有人／審閱者"},
        "language": "en",
        "playbook": "services",
        "focus": {"en": "Core path + owner review", "zh": "核心流程＋擁有人檢視"},
        "lang": "en",
        "brand": {
            "id": "brand-2601-0001",
            "name": "Northstar Advisory",
            "project": "Northstar Advisory · Pilot brief",
            "product": "Forecast model and weekly operating cadence",
            "market": "United Kingdom",
            "positioning": "Advisory for growing B2B revenue teams",
            "criteria": "COOs and finance leaders at growing mid-market B2B companies",
            "tone": "Clear and practical",
            "exclusions": "No unapproved pricing, guarantees or outcome claims",
            "glossary": "Operating cadence = weekly planning and review rhythm",
            "playbook": "services",
            "signature": "Northstar Advisory Team",
            "defaultLanguage": "en",
            "approvedClaims": "Weekly operating cadence",
        },
        "brief": {
            "name": "northstar-advisory-brief.md",
            "sections": [
                ("Deliverables", "Deliverables include a forecast model and weekly operating cadence."),
                ("Engagement", "Each engagement starts with a two-week baseline review and a shared weekly operating cadence."),
            ],
        },
        "buyers": [
            _buyer("10000000-0000-4000-8000-000000000001", "Harbour Foods", "w",
                   ("United Kingdom", "英國"),
                   ("Expanding wholesale range across regional grocers.", "正擴展地區超市嘅批發產品線。"),
                   ("How do you usually trial a new forecasting partner?", "你哋通常點樣試用新嘅預測合作夥伴？")),
            _buyer("10000000-0000-4000-8000-000000000002", "Contoso Retail", "r",
                   ("United Kingdom", "英國"),
                   ("Opening two new regional stores next quarter.", "下季會開兩間新嘅地區分店。"),
                   ("What would a useful first forecast review cover?", "第一次預測檢視最應該包括咩？")),
        ],
    },
    {
        "id": "P02",
        "role": {"en": "Operator", "zh": "銷售人員"},
        "language": "zh",
        "playbook": "services",
        "focus": {"en": "Cantonese core path", "zh": "廣東話核心流程"},
        "lang": "zh",
        "brand": {
            "id": "brand-2601-0002",
            "name": "Northstar Advisory 顧問",
            "project": "Northstar Advisory 顧問 · 廣東話試用",
            "product": "預測模型及每週營運節奏",
            "market": "Hong Kong",
            "positioning": "為成長中 B2B 團隊提供營運顧問服務",
            "criteria": "成長中 B2B 公司嘅營運總監及財務主管",
            "tone": "清晰、務實",
            "exclusions": "不可提出未批准嘅價格或成效保證",
            "glossary": "營運節奏 = 每週檢視同規劃節奏",
            "playbook": "services",
            "signature": "Northstar Advisory 團隊",
            "defaultLanguage": "zh",
            "approvedClaims": "每週營運節奏",
        },
        "brief": {
            "name": "northstar-advisory-brief-zh.md",
            "sections": [
                ("交付項目", "交付項目包括預測模型及每週營運節奏。"),
                ("合作流程", "每次合作會先進行兩星期基線檢視，再建立共同嘅每週營運節奏。"),
            ],
        },
        "buyers": [
            _buyer("20000000-0000-4000-8000-000000000001", "海港食品", "w",
                   ("Hong Kong", "香港"),
                   ("正擴展地區超市嘅批發產品線。", "正擴展地區超市嘅批發產品線。"),
                   ("你哋通常點樣試用新嘅預測合作夥伴？", "你哋通常點樣試用新嘅預測合作夥伴？")),
            _buyer("20000000-0000-4000-8000-000000000002", "康德零售", "r",
                   ("Hong Kong", "香港"),
                   ("下季會開兩間新嘅地區分店。", "下季會開兩間新嘅地區分店。"),
                   ("第一次預測檢視最應該包括咩？", "第一次預測檢視最應該包括咩？")),
        ],
    },
    {
        "id": "P03",
        "role": {"en": "Operator", "zh": "銷售人員"},
        "language": "en",
        "playbook": "wholesale",
        "focus": {"en": "Wholesale core path + recovery", "zh": "批發核心流程＋復原"},
        "lang": "en",
        "brand": {
            "id": "brand-2601-0003",
            "name": "Harbour Provisions",
            "project": "Harbour Provisions · Wholesale pilot",
            "product": "Organic rice snack packs (12 × 40 g cases)",
            "market": "United Kingdom",
            "positioning": "Wholesale supplier of organic rice snacks for independent grocers and regional distributors",
            "criteria": "Independent grocers and regional distributors ordering at least 20 cases",
            "tone": "Friendly and concise",
            "exclusions": "No private-label claims or unapproved delivery promises",
            "glossary": "Case = 12 retail packs of 40 g",
            "playbook": "wholesale",
            "signature": "Harbour Provisions Trade Team",
            "defaultLanguage": "en",
            "approvedClaims": "12 × 40 g retail packs per case",
        },
        "brief": {
            "name": "harbour-provisions-brief.md",
            "sections": [
                ("Product range", "Organic rice snack packs ship in 12 × 40 g retail packs per case."),
                ("Trade terms", "Minimum opening order is 20 cases with a four-week lead time. Sample cases are available for approved trade buyers."),
            ],
        },
        "buyers": [
            _buyer("30000000-0000-4000-8000-000000000001", "Contoso Retail", "r",
                   ("United Kingdom", "英國"),
                   ("Reviewing snack ranges for three new convenience stores.", "正為三間新便利店檢視小食產品線。"),
                   ("What case sizes work best for a first trial?", "第一次試貨最合適嘅箱裝尺寸係咩？")),
            _buyer("30000000-0000-4000-8000-000000000002", "Fabrikam Grocers", "w",
                   ("United Kingdom", "英國"),
                   ("Consolidating suppliers for a regional wholesale programme.", "正為地區批發計劃整合供應商。"),
                   ("Which trade terms matter most for a regional listing?", "地區上架最重視邊啲貿易條款？")),
        ],
    },
    {
        "id": "P04",
        "role": {"en": "Operator", "zh": "銷售人員"},
        "language": "mixed",
        "playbook": "partnership",
        "focus": {"en": "Mixed-language core path", "zh": "中英混合核心流程"},
        "lang": "en",
        "brand": {
            "id": "brand-2601-0004",
            "name": "Meridian Data Partners",
            "project": "Meridian Data Partners · Partnership pilot",
            "product": "Retail analytics referral partnership",
            "market": "Singapore and Hong Kong",
            "positioning": "Referral partner programme for retail analytics implementation",
            "criteria": "Boutique retail consultancies and regional system integrators",
            "tone": "Direct and collaborative",
            "exclusions": "No reseller discounts or exclusivity without written approval",
            "glossary": "Referral partner = introduces opportunities and supports discovery",
            "playbook": "partnership",
            "signature": "Meridian Partnerships Team",
            "defaultLanguage": "en",
            "approvedClaims": "15% referral commission on first-year subscription value",
        },
        "brief": {
            "name": "meridian-data-partners-brief.md",
            "sections": [
                ("Partnership model", "Referral partners introduce retail analytics opportunities and support discovery calls."),
                ("Commercial terms", "Partners receive a 15% referral commission on first-year subscription value. Joint onboarding takes two weeks."),
            ],
        },
        "buyers": [
            _buyer("40000000-0000-4000-8000-000000000001", "Lumen Retail Group", "r",
                   ("Singapore", "新加坡"),
                   ("Exploring analytics partners for a regional store rollout.", "正為地區分店擴展尋找分析合作夥伴。"),
                   ("How do you usually structure referral commissions?", "你哋通常點樣設計轉介佣金？")),
            _buyer("40000000-0000-4000-8000-000000000002", "Kowloon Market Lab", "w",
                   ("Hong Kong", "香港"),
                   ("Looking for a joint onboarding partner for retail clients.", "正為零售客戶尋找聯合導入合作夥伴。"),
                   ("What does joint onboarding look like in the first month?", "第一個月嘅聯合導入通常點運作？")),
        ],
    },
    {
        "id": "P05",
        "role": {"en": "Reviewer / editor", "zh": "審閱者／編輯"},
        "language": "zh",
        "playbook": "agency",
        "focus": {"en": "Review & approval path + bilingual feedback", "zh": "審閱批核流程＋雙語意見"},
        "lang": "zh",
        "brand": {
            "id": "brand-2601-0005",
            "name": "Studio Willow 設計事務所",
            "project": "Studio Willow 設計事務所 · 月費試用",
            "product": "品牌設計月費服務",
            "market": "Hong Kong",
            "positioning": "為本地零售品牌提供每月品牌設計同內容支援",
            "criteria": "有實體店或網店、每月需要持續設計支援嘅本地零售品牌",
            "tone": "專業、親切",
            "exclusions": "不可承諾未批准嘅廣告成效或免費額外工作",
            "glossary": "月費服務 = 每月固定設計時數同檢視會議",
            "playbook": "agency",
            "signature": "Studio Willow 團隊",
            "defaultLanguage": "zh",
            "approvedClaims": "每月 20 小時品牌設計支援及一次檢視會議",
        },
        "brief": {
            "name": "studio-willow-brief-zh.md",
            "sections": [
                ("月費服務範圍", "每月包括 20 小時品牌設計支援及一次檢視會議。"),
                ("合作流程", "首月會先完成品牌資產檢視，之後按月提交設計排期。"),
            ],
        },
        "buyers": [
            _buyer("50000000-0000-4000-8000-000000000001", "美好零售", "r",
                   ("Hong Kong", "香港"),
                   ("準備為新分店更新品牌設計。", "準備為新分店更新品牌設計。"),
                   ("月費服務會唔會包括新分店嘅設計？", "月費服務會唔會包括新分店嘅設計？")),
            _buyer("50000000-0000-4000-8000-000000000002", "東方食品", "w",
                   ("Hong Kong", "香港"),
                   ("想為節日推廣準備一套視覺素材。", "想為節日推廣準備一套視覺素材。"),
                   ("節日推廣素材通常要預留幾多時間？", "節日推廣素材通常要預留幾多時間？")),
        ],
    },
]


def _document(pack: dict[str, Any], date_str: str) -> dict[str, Any]:
    doc_id = f"brief-{pack['id'].lower()}"
    chunks = []
    total = 0
    for index, (heading, text) in enumerate(pack["brief"]["sections"], start=1):
        total += len(text)
        chunks.append({"id": f"{doc_id}-c{index}", "heading": heading, "text": text})
    return {
        "id": doc_id,
        "name": pack["brief"]["name"],
        "kind": "file",
        "sourceType": "md",
        "role": "profile",
        "date": date_str,
        "version": 1,
        "characters": max(1, total),
        "chunks": chunks,
    }


def build_seed_archive(pack: dict[str, Any], date_str: str | None = None) -> dict[str, Any]:
    date_str = date_str or datetime.now(timezone.utc).date().isoformat()
    brand = {**pack["brand"], "aiModel": "mimo-v2.6-flash", "aiBudgetUsd": 0}
    buyers = [{**buyer, "date": date_str} for buyer in pack["buyers"]]
    room = {
        "brand": brand,
        "documents": [_document(pack, date_str)],
        "knowledgeEntries": [],
        "opportunities": [],
        "followups": [],
        "cadenceEvents": [],
        "buyerContacts": [],
        "mailboxItems": [],
        "buyerNotes": [],
        "enabled": True,
        "memories": [],
        "threads": [],
        "drafts": [],
        "saved": [],
        "manual": buyers,
    }
    return {
        "version": 1,
        "current": brand["id"],
        "lang": pack["lang"],
        "rooms": [room],
        "personal": [],
        "playbookLibrary": [],
        "onboarding": {
            "mode": "clean",
            "profileConfirmed": True,
            "demoOpen": False,
            "sampleReplyDone": False,
        },
    }


@contextmanager
def _app_environment(dsn: str, port: int):
    keys = [
        "BUYEROS_STUDIO_PILOT", "STUDIO_PILOT_DSN", "STUDIO_PILOT_PORT", "STUDIO_PILOT_MAIL_MODE",
        "BUYEROS_GMAIL_OFFLINE", "STUDIO_PILOT_LEGACY_SAMPLE", "STUDIO_PILOT_WORKER",
        "STUDIO_PILOT_WORKER_DSN", "STUDIO_PILOT_GO", "STUDIO_PILOT_QA_BUILD", "STUDIO_PILOT_HOSTED",
        "STUDIO_PILOT_OIDC_PROVIDER", "STUDIO_PILOT_OIDC_ISSUER", "STUDIO_PILOT_OIDC_AUTHORIZATION_ENDPOINT",
        "STUDIO_PILOT_OIDC_TOKEN_ENDPOINT", "STUDIO_PILOT_OIDC_JWKS_URI", "STUDIO_PILOT_OIDC_JWKS",
        "STUDIO_PILOT_OIDC_CLIENT_ID", "STUDIO_PILOT_OIDC_CLIENT_SECRET", "STUDIO_PILOT_OIDC_AUDIENCE",
        "STUDIO_PILOT_OIDC_ALLOW_LOOPBACK", "STUDIO_PILOT_MAIL_KEY", "STUDIO_PILOT_MAIL_FROM",
        "STUDIO_PILOT_PUBLIC_URL",
    ]
    previous = {key: os.environ.get(key) for key in keys}
    try:
        os.environ["BUYEROS_STUDIO_PILOT"] = "1"
        os.environ["STUDIO_PILOT_DSN"] = dsn
        os.environ["STUDIO_PILOT_PORT"] = str(port)
        os.environ["STUDIO_PILOT_MAIL_MODE"] = "capture"
        os.environ["BUYEROS_GMAIL_OFFLINE"] = "1"
        os.environ["STUDIO_PILOT_LEGACY_SAMPLE"] = "0"
        for key in keys:
            if key in {"BUYEROS_STUDIO_PILOT", "STUDIO_PILOT_DSN", "STUDIO_PILOT_PORT",
                       "STUDIO_PILOT_MAIL_MODE", "BUYEROS_GMAIL_OFFLINE", "STUDIO_PILOT_LEGACY_SAMPLE"}:
                continue
            os.environ.pop(key, None)
        yield
    finally:
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def _ledger_counts(dsn: str) -> dict[str, int]:
    with psycopg.connect(dsn) as conn:
        go_calls = conn.execute("SELECT count(*) FROM studio_pilot.go_calls").fetchone()[0]
        charge_micros = conn.execute(
            "SELECT coalesce(sum(charge_micros), 0) FROM studio_pilot.go_calls"
        ).fetchone()[0]
        mail_active = conn.execute(
            "SELECT count(*) FROM studio_pilot.mail_outbox WHERE status IN ('queued','sent','failed')"
        ).fetchone()[0]
    return {"goCalls": int(go_calls), "chargedMicros": int(charge_micros), "mailActive": int(mail_active)}


def _run_sheet_markdown(run_id: str, url: str, accounts: list[dict[str, Any]],
                        checks: list[dict[str, Any]], ready: bool, created_at: str) -> str:
    lines = [
        "# BuyerOS — Five-person pilot seed run sheet / 五人試用種子執行清單",
        "",
        f"- Run id: `{run_id}`",
        f"- Generated: {created_at}",
        f"- Local pilot URL: {url}",
        "- Mode: Simulation only · 0 model calls · no email sending · local isolated database only",
        f"- Seed readiness: {'READY' if ready else 'CHECK NEEDED'}",
        "",
        "## Seed readiness checks / 種子準備檢查",
        "",
        *[f"- [{'x' if check['ok'] else ' '}] {check['label']}" for check in checks],
        "",
        "## Accounts / 帳戶",
        "",
        "Passphrases are stored by the launcher in the Windows-encrypted file `credentials.dpapi` in this run folder. Use Show privately for one code at a time.",
        "",
        "| Code | Alias | Role | Language | Playbook | Seeded brand | Brief | Buyers |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for account in accounts:
        buyers = ", ".join(account.get("buyers") or []) or "—"
        lines.append(
            f"| {account['code']} | `{account['alias']}` | {account.get('role') or '—'} | {account.get('language') or '—'} | "
            f"{account.get('playbook') or '—'} | {account.get('brandName') or 'Clean merge workspace (no brand)'} | "
            f"{account.get('briefName') or '—'} | {buyers} |"
        )
    lines.extend([
        "",
        "## Commands / 指令（PowerShell, repository root）",
        "",
        "```powershell",
        "./scripts/start-studio-pilot.ps1 -Mode Seed -SeedAction Status -RunId " + run_id,
        "./scripts/start-studio-pilot.ps1 -Mode Seed -SeedAction Show -RunId " + run_id + " -Slot P01",
        "./scripts/start-studio-pilot.ps1 -Mode Cohort -Offline -RunId " + run_id,
        "./scripts/start-studio-pilot.ps1 -Mode Seed -SeedAction Cleanup -RunId " + run_id,
        "```",
        "",
        "## Before P01 starts / P01 開始前",
        "",
        "- [ ] Open the local pilot URL in Edge and sign in as P01 using the private Show command.",
        "- [ ] Confirm only P01's seeded brand, one brief and two buyers appear, with no chat history.",
        "- [ ] Confirm the chat shows Offline simulation, never connect a real Gmail account, and use test data only.",
        "- [ ] Keep the separate facilitator merge account (LEAD) for importing the five slot kits at the end.",
        "",
        "## Per-participant procedure / 每位參加者流程",
        "",
        "1. Sign in as P0x; confirm the assigned brand, brand brief and two buyers are present and the workspace is otherwise clean.",
        "2. Open **Pilot session → Task runner** and follow the facilitator task script (45-minute standard flow; core path target ≤ 10:00).",
        "3. Open **Pilot session → Pilot cohort**, start only that code, record each of the seven tasks, finish the session and score the four 1–5 criteria.",
        "4. In **Pilot cohort**, choose **Export slot kit** for that code and save `studio-pilot-slot-P0x.json`. Sign out before the next participant.",
        "5. Do not edit exported slot kit JSON by hand; checksums reject modified or corrupted files.",
        "",
        "## Facilitator merge / 主持合併",
        "",
        "1. Sign in to the facilitator merge account (`LEAD` alias above); this workspace has no seeded brand and is not a participant slot.",
        "2. Open **Pilot session → Pilot cohort**, import the five `studio-pilot-slot-P0x.json` files and confirm `5/5` imported.",
        "3. Review the gates (4/5 unaided core paths, median core path ≤ 10:00, zero unresolved P0/P1, all four scorecard averages ≥ 4/5) and export the **Evidence report**, **Pilot kit JSON**, **Scorecard CSV** and **Task script Markdown**.",
        "4. After the pilot, run the Seed Cleanup command above and remove the local `credentials.dpapi` file when no longer needed. Keep this run sheet, the manifest and the evidence exports for review.",
        "",
        "## Privacy and spend / 私隱同花費",
        "",
        "- Each code has a separate local login and personal workspace; do not share participant passphrases between accounts.",
        "- Use test brand data only. Do not enter real customer names, emails, document text or secrets in labels, observer notes or scorecard notes.",
        "- Seeding runs in offline simulation and verifies 0 provider calls, 0 charged and 0 queued/sent/failed mail. Production is unchanged.",
        "",
    ])
    return "\n".join(lines)


def seed_cohort(
    dsn: str,
    run_id: str,
    *,
    port: int = DEFAULT_PORT,
    output_dir: Path,
    now: datetime | None = None,
    include_facilitator: bool = True,
) -> dict[str, Any]:
    if not re.fullmatch(r"[a-z0-9]{4,12}", run_id):
        raise ValueError("Run id must be 4-12 lowercase letters or digits.")
    now = now or datetime.now(timezone.utc)
    date_str = now.date().isoformat()
    origin = "http://127.0.0.2:55227" if port == 55227 else f"http://127.0.0.1:{port}"
    headers = {"Origin": origin, "X-Pilot-Request": "1"}
    run_dir = Path(output_dir) / run_id
    if run_dir.exists():
        raise FileExistsError(f"Seed output already exists for run {run_id}: {run_dir}")
    before: dict[str, int] | None = None

    from fastapi.testclient import TestClient
    from .app import create_app

    accounts: list[dict[str, Any]] = []
    credentials: list[dict[str, Any]] = []
    seeded_verified = 0
    logins_verified = 0
    simulation_env = False

    with _app_environment(dsn, port):
        simulation_env = (
            os.environ.get("STUDIO_PILOT_HOSTED") != "1"
            and os.environ.get("STUDIO_PILOT_GO") != "1"
            and os.environ.get("STUDIO_PILOT_MAIL_MODE") == "capture"
        )
        with TestClient(create_app(), base_url=origin, headers=headers) as client:
            before = _ledger_counts(dsn)
            for pack in SEED_PACKS:
                client.cookies.clear()
                alias = f"pilot-{run_id}-{pack['id'].lower()}"
                passphrase = secrets.token_urlsafe(18)
                response = client.post("/api/pilot/register", json={
                    "name": alias, "passphrase": passphrase, "role": "operator",
                })
                if not response.is_success:
                    raise RuntimeError(f"Could not register {pack['id']}: {response.status_code} {response.text[:160]}")
                state = client.get("/api/pilot/workspace").json()
                if state.get("archive") is not None or state.get("projects") != []:
                    raise RuntimeError(f"Fresh account {pack['id']} was not clean.")
                actor_id = state["actor"]["id"]
                saved = client.put("/api/pilot/workspace", json={
                    "actorId": actor_id,
                    "expected": state["revision"],
                    "operation": uuid.uuid4().hex,
                    "archive": build_seed_archive(pack, date_str),
                })
                if not saved.is_success:
                    raise RuntimeError(f"Could not seed {pack['id']}: {saved.status_code} {saved.text[:160]}")
                check = client.get("/api/pilot/workspace").json()
                rooms = (check.get("archive") or {}).get("rooms") or []
                room = rooms[0] if len(rooms) == 1 else {}
                brand = room.get("brand") or {}
                documents = room.get("documents") or []
                manual = room.get("manual") or []
                if (brand.get("name") != pack["brand"]["name"]
                        or brand.get("id") != pack["brand"]["id"]
                        or brand.get("playbook") != pack["playbook"]
                        or brand.get("defaultLanguage") != pack["lang"]
                        or len(documents) != 1 or documents[0].get("name") != pack["brief"]["name"]
                        or len(documents[0].get("chunks") or []) != len(pack["brief"]["sections"])
                        or sorted(item.get("name") for item in manual) != sorted(item["name"] for item in pack["buyers"])
                        or (check.get("archive") or {}).get("lang") != pack["lang"]):
                    raise RuntimeError(f"Seed verification failed for {pack['id']}.")
                seeded_verified += 1
                accounts.append({
                    "code": pack["id"],
                    "alias": alias,
                    "actorId": actor_id,
                    "brandName": pack["brand"]["name"],
                    "role": pack["role"]["en"],
                    "language": pack["language"],
                    "playbook": pack["playbook"],
                    "briefName": pack["brief"]["name"],
                    "buyers": [buyer["name"] for buyer in pack["buyers"]],
                })
                credentials.append({
                    "code": pack["id"], "alias": alias, "passphrase": passphrase,
                    "brandName": pack["brand"]["name"], "role": pack["role"]["en"],
                    "language": pack["language"], "playbook": pack["playbook"],
                })
            if include_facilitator:
                client.cookies.clear()
                alias = f"pilot-{run_id}-lead"
                passphrase = secrets.token_urlsafe(18)
                response = client.post("/api/pilot/register", json={
                    "name": alias, "passphrase": passphrase, "role": "operator",
                })
                if not response.is_success:
                    raise RuntimeError(f"Could not register facilitator account: {response.status_code} {response.text[:160]}")
                state = client.get("/api/pilot/workspace").json()
                if state.get("archive") is not None:
                    raise RuntimeError("Fresh facilitator account was not clean.")
                accounts.append({
                    "code": "LEAD",
                    "alias": alias,
                    "actorId": state["actor"]["id"],
                    "brandName": None,
                    "role": "Facilitator merge account",
                    "language": None,
                    "playbook": None,
                    "briefName": None,
                    "buyers": [],
                })
                credentials.append({
                    "code": "LEAD", "alias": alias, "passphrase": passphrase,
                    "brandName": None, "role": "Facilitator merge account",
                    "language": None, "playbook": None,
                })
            # Verify every seeded account can sign in and sees only its own seeded workspace.
            for account, entry in zip(accounts, credentials):
                client.cookies.clear()
                login = client.post("/api/pilot/login", json={
                    "name": entry["alias"], "passphrase": entry["passphrase"],
                })
                if not login.is_success:
                    raise RuntimeError(f"Seeded login failed for {account['code']}.")
                view = client.get("/api/pilot/workspace").json()
                if account["code"] == "LEAD":
                    valid = view.get("archive") is None and view.get("projects") == []
                else:
                    rooms = (view.get("archive") or {}).get("rooms") or []
                    valid = (len(rooms) == 1
                             and (rooms[0].get("brand") or {}).get("name") == account["brandName"]
                             and len(rooms[0].get("manual") or []) == 2)
                if not valid:
                    raise RuntimeError(f"Isolation verification failed for {account['code']}.")
                logins_verified += 1

    if before is None:
        raise RuntimeError("Seed ledger baseline was not captured.")
    after = _ledger_counts(dsn)
    go_added = after["goCalls"] - before["goCalls"]
    charged_added = after["chargedMicros"] - before["chargedMicros"]
    checks = [
        {
            "key": "simulation",
            "ok": simulation_env,
            "label": "Simulation-only seed environment (capture mail; hosted identity and Go live mode off)",
        },
        {
            "key": "isolated_accounts",
            "ok": len(accounts) >= len(SEED_PACKS)
                  and len({account["actorId"] for account in accounts}) == len(accounts)
                  and logins_verified == len(accounts),
            "label": f"Separate local accounts verified: {logins_verified}/{len(accounts)} sign-ins, each sees only its own workspace",
        },
        {
            "key": "seeded_content",
            "ok": seeded_verified == len(SEED_PACKS),
            "label": f"Seeded brand, brief, playbook, language and two buyers verified: {seeded_verified}/{len(SEED_PACKS)}",
        },
        {
            "key": "provider_zero",
            "ok": go_added == 0 and charged_added == 0,
            "label": f"Provider ledger unchanged during seeding: +{go_added} calls, +{charged_added} micros charged",
        },
        {
            "key": "mail_zero",
            "ok": after["mailActive"] == 0,
            "label": f"Queued, sent or failed mail remains zero ({after['mailActive']})",
        },
    ]
    ready = all(check["ok"] for check in checks)
    created_at = now.isoformat()
    manifest = {
        "format": SEED_FORMAT,
        "runId": run_id,
        "createdAt": created_at,
        "mode": "simulation",
        "origin": origin,
        "accounts": accounts,
        "checks": checks,
        "ready": ready,
        "ledger": {
            "before": before, "after": after,
            "goCallsAdded": go_added, "chargedMicrosAdded": charged_added,
        },
    }
    run_dir.mkdir(parents=True, exist_ok=False)
    (run_dir / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    (run_dir / "run-sheet.md").write_text(
        _run_sheet_markdown(run_id, origin + "/", accounts, checks, ready, created_at), encoding="utf-8",
    )
    return {
        "ok": True,
        "runId": run_id,
        "runDir": str(run_dir),
        "runSheet": str(run_dir / "run-sheet.md"),
        "manifest": str(run_dir / "manifest.json"),
        "url": origin + "/",
        "accounts": accounts,
        "credentials": credentials,
        "checks": checks,
        "ready": ready,
        "ledger": manifest["ledger"],
    }


def _read_manifest(run_id: str, output_dir: Path) -> dict[str, Any]:
    if not re.fullmatch(r"[a-z0-9]{4,12}", run_id):
        raise ValueError("Invalid run id.")
    path = Path(output_dir) / run_id / "manifest.json"
    if not path.exists():
        raise FileNotFoundError(f"No seed manifest found for run {run_id}: {path}")
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if manifest.get("format") != SEED_FORMAT or manifest.get("runId") != run_id:
        raise ValueError("Seed manifest does not match this run id.")
    return manifest


def status_cohort(setup_dsn: str, run_id: str, *, output_dir: Path) -> dict[str, Any]:
    manifest = _read_manifest(run_id, output_dir)
    accounts = manifest.get("accounts") or []
    actor_ids = [account["actorId"] for account in accounts]
    with psycopg.connect(setup_dsn) as conn:
        rows = conn.execute(
            "SELECT id::text AS id, name FROM studio_pilot.actors WHERE id = ANY(%s::uuid[])",
            (actor_ids,),
        ).fetchall()
    existing = {row[0]: row[1] for row in rows}
    accounts_alive = sum(1 for account in accounts
                         if existing.get(account["actorId"]) == account["alias"])
    ledger = _ledger_counts(setup_dsn)
    checks = list(manifest.get("checks") or [])
    checks = [
        *checks,
        {
            "key": "accounts_present",
            "ok": accounts_alive == len(accounts),
            "label": f"Seeded accounts present: {accounts_alive}/{len(accounts)}",
        },
    ]
    ready = bool(manifest.get("ready")) and all(check["ok"] for check in checks)
    return {
        "ok": True,
        "action": "status",
        "runId": run_id,
        "ready": ready,
        "accounts": len(accounts),
        "accountsAlive": accounts_alive,
        "checks": checks,
        "ledger": ledger,
        "runSheet": str(Path(output_dir) / run_id / "run-sheet.md"),
    }


def cleanup_cohort(setup_dsn: str, run_id: str, *, output_dir: Path,
                   now: datetime | None = None) -> dict[str, Any]:
    manifest = _read_manifest(run_id, output_dir)
    accounts = manifest.get("accounts") or []
    if not accounts:
        raise RuntimeError("Seed manifest contains no accounts; refusing cleanup.")
    actor_ids: list[str] = []
    for account in accounts:
        actor_id = str(uuid.UUID(account["actorId"]))
        alias = account.get("alias") or ""
        if not alias.startswith(f"pilot-{run_id}-") or actor_id != account["actorId"]:
            raise RuntimeError("Seed manifest account does not match this run id; refusing cleanup.")
        actor_ids.append(actor_id)
    now = now or datetime.now(timezone.utc)
    with psycopg.connect(setup_dsn) as conn:
        rows = conn.execute(
            "SELECT id::text AS id, name FROM studio_pilot.actors WHERE id = ANY(%s::uuid[])",
            (actor_ids,),
        ).fetchall()
        expected = {account["actorId"]: account["alias"] for account in accounts}
        for actor_id, name in rows:
            if expected.get(actor_id) != name:
                raise RuntimeError("An account in this run has an unexpected name; refusing cleanup.")
        workspace_rows = conn.execute(
            "SELECT id::text FROM studio_pilot.workspaces WHERE created_by = ANY(%s::uuid[])",
            (actor_ids,),
        ).fetchall()
        workspace_ids = [row[0] for row in workspace_rows]
        if workspace_ids:
            conn.execute("DELETE FROM studio_pilot.workspaces WHERE id = ANY(%s::uuid[])", (workspace_ids,))
        conn.execute("DELETE FROM studio_pilot.actors WHERE id = ANY(%s::uuid[])", (actor_ids,))
        remaining_actors = conn.execute(
            "SELECT count(*) FROM studio_pilot.actors WHERE id = ANY(%s::uuid[]) OR name = ANY(%s::text[])",
            (actor_ids, list(expected.values())),
        ).fetchone()[0]
        remaining_workspaces = conn.execute(
            "SELECT count(*) FROM studio_pilot.workspaces WHERE id = ANY(%s::uuid[])",
            (workspace_ids,),
        ).fetchone()[0]
        conn.commit()
    result = {
        "ok": remaining_actors == 0 and remaining_workspaces == 0,
        "action": "cleanup",
        "runId": run_id,
        "cleanedAt": now.isoformat(),
        "actorsDeleted": len(accounts) - int(remaining_actors),
        "workspacesDeleted": len(workspace_ids) - int(remaining_workspaces),
        "remainingActors": int(remaining_actors),
        "remainingWorkspaces": int(remaining_workspaces),
    }
    (Path(output_dir) / run_id / "cleanup.json").write_text(
        json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8",
    )
    return result


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Seed, verify or clean up local five-person pilot workspaces.")
    parser.add_argument("--action", choices=("create", "status", "cleanup"), default="create")
    parser.add_argument("--run-id", default="")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--output-dir", default="test-results/studio-pilot/cohorts")
    args = parser.parse_args(argv)
    output_dir = Path(args.output_dir)
    setup_dsn = os.environ.get("STUDIO_PILOT_SETUP_DSN") or os.environ.get("STUDIO_PILOT_DSN") or ""
    dsn = os.environ.get("STUDIO_PILOT_DSN") or setup_dsn
    try:
        if not dsn:
            raise RuntimeError("STUDIO_PILOT_DSN is required for local cohort seeding.")
        if args.action == "create":
            run_id = args.run_id or secrets.token_hex(4)
            result = seed_cohort(dsn, run_id, port=args.port, output_dir=output_dir)
        else:
            if not args.run_id:
                raise ValueError("--run-id is required for status and cleanup.")
            if not setup_dsn:
                raise RuntimeError("STUDIO_PILOT_SETUP_DSN is required for status and cleanup.")
            if args.action == "status":
                result = status_cohort(setup_dsn, args.run_id, output_dir=output_dir)
            else:
                result = cleanup_cohort(setup_dsn, args.run_id, output_dir=output_dir)
    except Exception as error:
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
