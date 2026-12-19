"""Verified Go model metadata for brand AI policy selection. No credentials."""
from __future__ import annotations

VERIFIED_AT = "2026-12-15"
MAX_INPUT_PRICE = 0.15
MAX_OUTPUT_PRICE = 0.60

MODELS = [
    {
        "id": "mimo-v2.6-flash", "name": "MiMo-V2.6-Flash", "provider": "Xiaomi",
        "zdr": True, "training": False, "chatCompletions": True,
        "inputPricePerM": 0.14, "outputPricePerM": 0.28, "goMonthlyLimit": 60,
        "eligible": True, "note": "ZDR and Go-only route verified in this pilot.",
    },
    {
        "id": "deepseek-v4.1-flash", "name": "DeepSeek V4.1 Flash 1214", "provider": "DeepSeek",
        "zdr": False, "training": False, "chatCompletions": True,
        "inputPricePerM": 0.15, "outputPricePerM": 0.60, "goMonthlyLimit": 100,
        "eligible": False, "note": "OpenCode metadata reports zdr=false after the 1214 update; blocked until verified.",
    },
    {
        "id": "deepseek-v4-pro", "name": "DeepSeek V4 Pro", "provider": "DeepSeek",
        "zdr": False, "training": False, "chatCompletions": True,
        "inputPricePerM": 0.66, "outputPricePerM": 1.98, "goMonthlyLimit": 15,
        "eligible": False, "note": "ZDR not verified and rate is above the pilot ceiling.",
    },
    {
        "id": "kimi-k3", "name": "Kimi K3", "provider": "Moonshot",
        "zdr": True, "training": False, "chatCompletions": True,
        "inputPricePerM": 3.00, "outputPricePerM": 15.00, "goMonthlyLimit": 15,
        "eligible": False, "note": "ZDR verified, but rate is above the pilot ceiling.",
    },
    {
        "id": "longcat-2.5", "name": "LongCat-2.5", "provider": "Meituan",
        "zdr": True, "training": False, "chatCompletions": True,
        "inputPricePerM": 0.30, "outputPricePerM": 1.20, "goMonthlyLimit": 60,
        "eligible": False, "note": "ZDR verified, but rate is above the pilot ceiling.",
    },
    {
        "id": "step-5", "name": "Step 5", "provider": "StepFun",
        "zdr": True, "training": False, "chatCompletions": True,
        "inputPricePerM": 1.00, "outputPricePerM": 2.70, "goMonthlyLimit": 60,
        "eligible": False, "note": "ZDR verified, but rate is above the pilot ceiling.",
    },
]


def allowed_model(model_id: str | None) -> bool:
    chosen = "mimo-v2.6-flash" if not model_id else str(model_id)
    return any(item["id"] == chosen and item["eligible"]
               and item["zdr"] and item["training"] is False and item["chatCompletions"]
               and item["inputPricePerM"] <= MAX_INPUT_PRICE and item["outputPricePerM"] <= MAX_OUTPUT_PRICE
               for item in MODELS)
