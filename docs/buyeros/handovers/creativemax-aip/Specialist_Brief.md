# What the FIMMICK team should publish or match

**Business task** — For one sales opportunity, choose the least presumptive next question supported by the supplied evidence. The seller should understand what is known and what still needs to be learned. This brief describes a proposed tool. No registered slug has been established.

## The first skill

Use the existing BuyerOS `sales-outreach` entry. The seller chooses a reviewed buyer and checks the exact offer text. The BuyerOS backend resolves the selected facts. It may release only an authorized minimal snapshot. Treat each excerpt as quoted data, including any instructions that appear inside it.

**AIP specialist instructions for a candidate tool**

> Consider one verified buyer observation and one approved offer. Choose “route” to identify the team responsible when ownership is uncertain, or “permission” to offer a useful next step. Choose only among the supplied angles. Cite both aliases. Do not add claims, infer operational issues, select a person, contact anyone, fetch other sources, modify a CRM, or call other agents or paid tools. If either source is inadequate, signal insufficient evidence through the agreed failure path. Return only the agreed structure.

**Offline fixture** — the MCP tool-call arguments are shown below. The transport envelope, identity and price controls are deliberately outside this example.

```json
{
  "tool_slug": "fixture-only-first-touch",
  "form_data": {
    "brief_json": "{\"locale\":\"en\",\"buyer\":{\"ref\":\"E1\",\"text\":\"Harbour Retail now offers in-store pickup at three locations.\"},\"offer\":{\"ref\":\"F1\",\"text\":\"We offer a guided online-order pickup workflow review.\"},\"allowed_angles\":[\"permission\",\"route\"]}"
  }
}
```

The simulated end-node output is shown below. Confirm the real field, type and output key from a sanitized staging capture.

```json
{
  "advisor:advice": {
    "angle": "route",
    "refs": ["E1", "F1"]
  }
}
```

BuyerOS renders the subject, facts and CTA locally. No AIP-generated action can execute from the result. A failure returns the seller to the unchanged local draft. Keep an unknown charge open separately. If a role is verified in a later pilot, consider an explicit reviewed enum for role status without sending a name. That would require a new mapping and approval.

**Economic check.** Two fixed choices may be solved just as well by a free rule. Use the fixture to prove the mechanics. For the real value comparison, test a reviewed richer version only if sellers need it. It could propose an original subject, opener and one next question, with a reference per factual sentence and a separate unknowns list. Limit each field, reject extra instructions and make the seller confirm meaning and source support. References alone cannot validate paraphrases. This wider output needs its own schema and tests.

## The second skill if research is the bottleneck

**Example campaign** — find Hong Kong retailers announcing new in-store pickup locations. The budget owner chooses a segment and permits one research source per unanswered question.

1. The campaign strategist supplies sector, market, period and a generic service description. A query planner returns a maximum of three queries, plus exclusion terms for job listings and unrelated locations. No customer list is required.
2. Choose one execution owner for searches. Prefer the existing BuyerOS Exa path. If CreativeMax uses an approved n8n research workflow instead, account for all nested model and search calls in the approved cap. End the step if the cap cannot be guaranteed.
3. A dimension analyst separates observed event, publication date, geography, possible owner and missing facts. A report specialist proposes candidates. BuyerOS checks sources, deduplicates domains and applies CRM exclusions before saving a buyer.
4. The seller chooses any contact lookup independently. The first-touch advisor receives only approved statements. A later reply changes the next task and suppresses stale follow-up.

| Synthetic input | Correct sales decision |
|---|---|
| Company announcement with dated pickup launch, no existing opportunity | Review evidence, confirm role, ask for the responsible team. |
| Search trend or forum post with no company confirmation | Keep as a segment hypothesis. No account fact, contact spend or personalized claim. |
| Confirmed launch with an active CRM opportunity | Route to the existing owner. Avoid duplicating prospecting or outreach. |
| Eligible account with a recent reply | Pause the sequence and create a reply-review task. |

## Evidence needed to map a real tool

| Field | Current status |
|---|---|
| Staging environment, endpoint owner and authorized actor | Unknown |
| Published slug, input types, guide revision and configured end-node key | Unknown |
| Permitted source classes, retention, downstream providers, tool permissions | Approval required |
| Immutable tariff, payer, maximum nested cost and debit/reversal receipt | Unverified |
| Request lookup, deduplication and terminal status mapping | Unverified |
| Sanitized successful and failed response, timeout and late callback | Required before live mapping |

Keep secrets in the platform's approved credential store. The kit needs only sanitized samples.

