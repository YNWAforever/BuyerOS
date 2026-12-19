"""Fixed TC-01 example for a single fictional conversation. No network access."""
from copy import deepcopy

from buyeros_api.studio_pilot.assistant import AssistantRequest, run_turn


PROMPTS = (
    "參考 TC-01，幫我揀三間英國批發商，再寫封英文開發信。",
    "第二間先。唔好太 hard sell。順便幫我諗三條開會可以問嘅問題。",
    "今次唔使寫信住。會議問題改做英文，以後每次開發信都短啲。",
)
EDIT = "I can send the product overview before our meeting."
NAMES = ("Example Alpha", "Example Bravo", "Example Charlie")
ORDER = ["case-1", "case-2", "case-3"]
SOURCE = "Thai rice for a proposed Great Britain wholesale, retail and foodservice pilot."
BRIEF = dict(product="Thai rice", market="UK", count=3, email=False,
             language="en", revision=1, concise=False)


def fixture():
    def label(text):
        return {"en": text, "zh": text}

    return dict(
        brand=dict(id="example", name="Example Rice", product="Thai rice", market="UK", tone="brief"),
        source=dict(name="TC-01 sample", date="2026-12-01", version=1, excerpt=SOURCE),
        buyers=[dict(id=key, name=name, channel="w", version=1, eligibility="accepted",
                     date="2026-12-01", region=label("United Kingdom"),
                     signal=label("Wholesale rice for restaurants and supermarkets."),
                     question=label("Which pack sizes are preferred?"))
                for key, name in zip(ORDER, NAMES, strict=True)],
    )


def conversation(backend, thread_id="fictional-tc01"):
    """Use real prior state. Only the seller edits a private draft between messages."""
    project = fixture()
    state = {}
    for index, text in enumerate(PROMPTS, 1):
        request = AssistantRequest(
            brandId="example", threadId=thread_id, clientMessageId=f"turn-{index}",
            revision=index, lang="zh", text=text, brief=state.get("brief", BRIEF),
            source=True, selected=state.get("selected", []), activeId=state.get("activeId"),
        )
        previous = deepcopy(state)
        plan = run_turn(request, project, state, True, backend=backend)
        if state != previous:
            raise ValueError("prior chat was mutated")
        result = plan["assistant"]
        state = dict(id=thread_id, brief=plan["brief"], plan=plan, selected=result["order"],
                     activeId=plan.get("buyerId"), stage=result["view"], source=True)
        if index == 2 and result["emails"]:
            edited = deepcopy(result["emails"][0])
            edited["body"] += "\n\n" + EDIT
            state["working"] = edited
        elif "working" in previous:
            state["working"] = previous["working"]
        yield request, previous, plan, state
