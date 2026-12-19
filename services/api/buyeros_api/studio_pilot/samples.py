"""Reserved sample-buyer helpers shared by Studio storage and analytics."""

DEMO_BUYER_ID = "00000000-0000-4000-8000-0000000000a1"


def is_sample_buyer(buyer: dict | None) -> bool:
    """Recognize both newly tagged samples and legacy onboarding demo records."""
    return bool(
        isinstance(buyer, dict)
        and (buyer.get("sample") is True or buyer.get("id") == DEMO_BUYER_ID)
    )
