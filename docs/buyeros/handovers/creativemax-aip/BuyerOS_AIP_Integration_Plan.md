# BuyerOS × FIMMICK AIP
## How to turn an account signal into a reviewed first touch

**Public handover edition.** Private references and deployment details are omitted. Start with [the parallel Codex task](Codex_Kickoff.md) before planning any shared file changes.

**Product and engineering decision brief · 26 December 2026 · Exploration only**

**Recommendation** — Pilot a single “Suggest an approach” action inside the BuyerOS draft editor. Use one confirmed buyer observation and one FIMMICK claim approved for external use. Ask a specialist which question to lead with and why. Show the suggestion beside a free local version. Measure the time saved and the quality of the next conversation before paying to run a chain of agents.

BuyerOS should decide **which account, which evidence, whose budget and which next action**. CreativeMax can decide how to run a permitted specialist. Keep n8n inside FIMMICK AIP for the workflows that need it. The seller owns approval. A generic prompt, agent name or connected account grants no additional authority.

| Decision | Recommendation this sprint |
|---|---|
| Build | Improve the local draft, add a fixture-backed comparison, agree the AIP input and output mapping. |
| Reuse | BuyerOS skills, native CRM matching, Exa and Xverum adapters, draft revisions and worker recovery. Use CreativeMax's AIGC MCP service for specialist selection and execution. |
| Verify | Actual published slug, permitted payer, execution price ceiling, charge receipt, safe recovery and current n8n configuration. |
| Defer | Automatic sequences, direct n8n webhooks from BuyerOS, a new universal gateway, CRM writes, autonomous contact discovery and broad Drive ingestion. |

### Where the evidence comes from

| Source | Confidence and limit |
|---|---|
| [BuyerOS at efdbc61e](https://github.com/YNWAforever/BuyerOS/tree/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9) | Source review of the matching tracked tree. The local working branch was behind. Repository behavior and configured activation can differ from production. |
| CreativeMax | Reviewed the MCP client contract and execution lifecycle. Published tool availability, authorization and tariffs still require staging confirmation. |
| Workflow examples | Historical examples informed the proposed agent roles. Current workflow versions, permissions and downstream providers remain unverified. |

The accompanying rehearsal uses fictional examples. No BuyerOS deployment, production database, real agent run, customer export, credit deduction or external message was involved.

## 1 · What the seller and marketer should experience

**Monday, campaign setup.** A marketer chooses a permitted case study and pitch deck in Conversation Studio and asks which retail segments to test. Drive excerpts stay in the existing ephemeral context. The marketer separately records a claim they can substantiate and is authorized to reuse in the project. An owner approves that claim and explicitly permits the minimal text to go to AIP. Skipping that step leaves the document available for local review only.

**Tuesday, target selection.** The founder asks for a short list of Hong Kong retailers introducing store pickup. Start with saved accounts and CRM matches. Exclude existing opportunities, suppressed accounts and recent replies. Use one approved research budget for any evidence gaps. Return a dated source, the relevant passage and the missing buying role for each account. A keyword trend can suggest a question. It cannot establish a company's plans.

**Wednesday, first touch.** A seller chooses one account. Show one supported observation, one approved offer, and the missing decision-maker role. The seller can use the free draft, select a quoted lookup separately if needed, or preview the permitted AIP request. The comparison survives page navigation for authorized users while current. No lookup is bundled into the writing action.

**Thursday, follow-through.** The seller edits, saves, verifies the claims and approves the exact revision. External sending remains a separate explicit decision. A new reply, opt-out, changed owner or stale source pauses follow-up. Marketing can review which questions earned qualified responses by segment using aggregated outcomes.

### Example review card · synthetic

| Field | Seller sees |
|---|---|
| Evidence E1 | Harbour Retail now offers in-store pickup at three locations. |
| Approved offer F1 | We offer a guided online-order pickup workflow review. |
| Still unknown | Who owns pickup operations and whether they want help. |
| Option A · ask for a referral | “Which team looks after the in-store pickup process?” |
| Option B · offer a useful next step | “Would it help if I shared the steps we review?” |
| Suggested choice | A for a general business inbox. Use B for a confirmed owner. Allow the seller to disagree. |
| Hong Kong wording | 「留意到 Harbour Retail 現時有三間分店提供到店取貨服務。想請教一下，邊個團隊負責跟進呢個流程？」 |
| Actions | Compare → Apply as edit → Save → Recheck claims. Keep citations in the review panel. |

An unanswered question is useful. The draft must never infer missed orders, budget, revenue loss or buying intent from this observation.

## 2 · Agents and external services worth connecting

The [BuyerOS catalogue](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/sales/catalogue.json#L13) contains 17 skill definitions, including the quick research alias. The [registry](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/sales/registry.py#L17) controls which skills exist. A skill describes the seller's task. A remote tool is an implementation choice for one step of it. The names below describe proposed roles. Only the underlying code and archive patterns were observed.

| Priority and owner | Existing route or source | Proposed output and decision | Effort / value |
|---|---|---|---|
| 1 · Sales owner, first touch | `sales-outreach` + one reviewed CreativeMax writing tool | Suggest an angle and a question for one evidenced account. Use factual text from BuyerOS. Delay free-form copy until it earns a quality advantage. | Small offline / high adoption potential |
| 2 · Founder, identify roles | `sales-qualify` and `sales-contacts` + [Xverum MCP](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/providers/xverum_mcp.py#L16) | Suggest role hypotheses first. Search permitted company or people records only after a quote. Enrich the selected person or request email separately. Preserve source and confidence. No contact details enter the writer. | Medium / high pipeline value |
| 3 · Growth, market scout | `sales-icp` and `sales-prospect` + Market Research | Adapt query generation, dimension analysis and final synthesis into 2–3 segment hypotheses. Let the marketer choose one. Verify actual buyers through [native Exa search](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/providers/exa_search.py#L15). Avoid simultaneous paid Tavily and Exa research on the same question. | Medium / high if account coverage improves |
| 4 · Marketing, language and objections | `sales-objections` and `sales-competitors` + Keywords Insight and social research | Convert aggregated market language into a testable objection and a campaign variant. Require period and region. Exclude personal profiles and account-level intent scoring. | Medium / medium |
| 5 · Account owner, meeting and follow-up | `sales-prep` and `sales-followup` + [native replies](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/services/campaign_replies.py) | Show verified previous interaction, unanswered question, proposed next step and owner. Suppress on reply or opt-out. Add manual LinkedIn and email draft steps after the first-touch trial. | Medium / high retention |
| 6 · Operations, morning review | WOZTELL Actions Hub v4 and v2 | Reuse the switch and child-workflow idea for an authenticated on-demand count and BuyerOS deep link. Bind user and workspace server-side. Leave approvals, contact data and outreach inside BuyerOS. | Later / measure weekly return |

**External API order.** Use [CRM snapshots](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/api/routes/crm_matching.py#L35) before spending on research. Introduce one read-only HubSpot match by normalized domain and known record ID if snapshots go stale. Surface collisions for review. Add Pipedrive only on customer demand. Preserve provider-specific usage limits, timeouts, cache age and provenance. Compare incremental qualified accounts per approved spend with the existing path. [Exa search reference](https://exa.ai/docs/reference/search) · [HubSpot CRM search reference](https://developers.hubspot.com/docs/api-reference/latest/crm/search-the-crm).

**Drive boundary.** [Conversation grounding](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/services/conversation_reply.py#L50) marks Drive-bearing turns ineligible for paid processing. [Sales context](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/sales/context.py#L17) and [contracts](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/sales/contracts.py#L585) restrict durable inputs. An approved source does not by itself authorize sending its text to CreativeMax. Keep raw decks, transcripts, links, OAuth data and unreviewed summaries out. If a usable claim cannot be independently authorized, use local drafting.

## 3 · Connection design

```mermaid
flowchart TD
  U["BuyerOS draft editor"] --> S["BuyerOS skill and evidence checks"]
  S --> D["Local draft"]
  S --> R["CRM, Exa or Xverum"]
  R --> E["Evidence review"]
  E --> S
  S --> G{"Approved AIP step?"}
  G -->|No| D
  G -->|Yes| W["Durable job and credit hold"]
  W --> M["CreativeMax AIGC MCP"]
  M --> F["Published specialist"]
  F --> N["Optional n8n workflow"]
  N -->|Internal callback| F
  M -->|History lookup| V["Validate result and scope"]
  V --> U
  D --> U
```

### A. Discover and map once per approved release

1. Use a backend MCP client. Negotiate a mutually supported protocol and verify method headers and authorization before any staging use. The existing BuyerOS provider clients cannot be assumed compatible. See [MCP tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools).
2. Distinguish the four transport-facing tools from the business catalogue. list-aigc-tools returns published, permitted tools with slug, required credits, input fields and `aigc://tools/{slug}`. Read the guide as data. A guide cannot change BuyerOS policy or select new actions. If there is no suitable slug, ask the AIP team for one narrow text tool.
3. Approve a mapping of BuyerOS capability, environment, payer, tool slug, field types, allowed values, guide/schema fingerprint, workflow version, expected output key, time limit and tariff. Reject file inputs, arbitrary URLs, extra keys and unreviewed changes. Never register all discovered tools.

### B. Run once and recover without duplicate spending

| Stage | Evidence in CreativeMax | BuyerOS requirement |
|---|---|---|
| Preview | Use the documented spendable balance for the approved billing identity. Never combine unrelated credit pools. | Name the approved payer, show the credit cap and released text, and distinguish provider units from USD. |
| Approve | Treat queued execution as a separate charge decision. | Require an enforceable price ceiling, a downstream budget and an authoritative charge or reversal receipt. |
| Submit | Confirm a pending submission and its history handle. | Persist approval, unique operation, reservation and outbox record together. Submit once after commit. Reconcile uncertain submissions without retrying. |
| Check | Confirm the configured end-node output shape and job identity. | Store the history handle server-side. Poll with bounded backoff. Verify ownership, state, size, language and references before presenting a suggestion. Completion alone cannot settle spend. |
| Apply | BuyerOS [canonical output checks](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/services/sales_outputs.py#L361) and [revision checks](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/services/draft_service.py#L358) already protect formal outputs. | Recheck current authorization, source versions, suppression, replies and draft state. Apply only on confirmation into a clean editor. Normal save invalidates prior claims and approval. No external send, CRM write or background save. |

**Workflow boundary.** Keep workflow acknowledgement and asynchronous callbacks inside the platform. Test successful, duplicate, missing and late callbacks in staging. BuyerOS uses the approved history interface only. Never ship workflow exports, deployment configuration or callback URLs in the client.

**Optional reverse MCP access.** If other FIMMICK agents later need BuyerOS context, start with a read-only `buyer_brief.read` for one short-lived, user-selected snapshot. Resolve tenant, actor and role on every request, limit returned fields to permitted excerpts with local aliases, and support revocation. A second `review_counts.read` could serve a morning summary. Avoid arbitrary search, full list export, quote acceptance, approval or send tools. First prove that a per-run projection cannot meet the use case.

## 4 · Delivery plan and investment gates

Estimates assume one experienced full-stack engineer with a FIMMICK AIP owner available for review. Exclude waiting for access, organization billing changes and model costs. Each row has an independent stopping point.

| Timing | Deliverable | What earns the next investment |
|---|---|---|
| Days 1–3 | Improve the free template and replay a synthetic comparison. Separate source IDs from customer copy. Give first touch and follow-up different purposes. | Draft remains usable with AIP off. No hidden charge. Two sellers can identify a useful action in under a minute in a walkthrough. |
| Days 4–8 | Add a private comparison UI, strict mapper, fixture client and consent preview. Obtain a sanitized catalogue sample through approved read-only discovery. | One reproducible mapping in staging or a precise missing-tool request. No live execution needed. |
| Weeks 3–4, conditional | Add durable execution, holds, recovery and monitoring. Rehearse with a controlled fake and simulate worker loss. Only after the billing and release gates pass, run one authorized synthetic job. | Reconcile the exact receipt and demonstrate rollback. A missing receipt or uncontrolled price blocks paid use. |
| Months 2–3 | Pilot first touch, then add role selection, CRM pre-check and a market hypothesis playbook. | Prove incremental value and a reliable cost per accepted draft. Keep separately quoted lookups and campaign-level caps. |
| Months 3–6 | Add reply-informed follow-up suggestions, aggregated playbook comparisons and optional authenticated status access. | Verify reliable reply linkage and sufficient reviewed outcomes before recommending ICP changes. Require a human to publish each change. |

**Pilot design.** Start with 20 permitted synthetic or redacted accounts split across English and Hong Kong Chinese. Two sellers compare a clean local version and a specialist version in randomized order without labels. Track preference, time to an acceptable first draft, major factual edits, unsupported claims, and AIP credits charged per accepted draft including paid failures. The offline demonstration tests mechanics only. A paid comparison requires separate approval.

**Proposed decision rule.** Expand if the specialist wins at least 14 of 20 account-level comparisons, median time drops by at least 25%, there are zero unsupported factual claims in accepted copy, and every debit is explained and within the pre-agreed cap. Count disagreements as ties. These are directional thresholds for a small trial. If a simple local rule performs equally well, keep it free and move AIP investment to segment research. In a later consented campaign, measure qualified replies and meetings per distinct contacted account, with opt-outs and duplicate touches as guardrails.

**Operational signals.** Record pending age, unresolved count and held credits by payer, quote mismatches, rejected output shape, stale drafts and acceptance. Pause new executions on any unexplained debit or repeat submission. Keep readback and reconciliation available. Expire previews and remove sensitive payloads from logs. Review retention in CreativeMax history and n8n execution records before sharing customer text.

## 5 · Implementation handoff

The following paths refer to BuyerOS. API paths are relative to `services/api/buyeros_api/`. New names are proposals. Check the current branch and migration head before coding.

| Change | Files and verification |
|---|---|
| Local control | Version [execution/handlers/draft_generate.py](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/execution/handlers/draft_generate.py#L27) with a separate renderer and validator. The existing body includes internal IDs and is common to both kinds. Preserve v1 replay. Validate v2 claims against native IDs stored separately. Test EN and zh-HK, both kinds, empty facts and saved v1. |
| Advisory mapping | Add `sales/aip_advice.py` and `providers/creativemax_mcp.py` behind an off-by-default backend capability. Use [native source resolution](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/sales/native_sources.py) and [sales/drafting.py](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/sales/drafting.py#L64) for eligibility. The latter materializes the first message against an eligible recipient. Avoid creating a recipient or inventing a new approved output. |
| Editor | Add `features/live/drafts/aip-advice.tsx` next to [drafts.tsx](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/features/live/drafts.tsx#L270). Reuse [the existing save route](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/api/routes/drafts.py#L130) with expected revision and idempotency. Verify dirty editor, reload, changed recipient, withdrawn evidence and stale proposals. |
| Admission | Keep [sales/actions.py](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/sales/actions.py#L11) and [conversation route admission](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/providers/conversation_route.py#L159) intact. The reviewed registry snapshot has an unregistered paid sales owner and a Singapore QA window ending 25 November 2026. A preview cannot grant production execution. Avoid outbound calls under [turn locks](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/services/conversation_turns.py#L1342). |
| Worker, later | Add an explicit `aip.step` only after approval. Extend [dispatcher](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/execution/dispatcher.py#L84), [step runner](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/execution/step_runner.py#L82), [provider context](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/execution/provider_context.py#L110), [recovery](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/services/worker_recovery.py#L46) and the selected [workflow controller](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/cloudflare-jobs/src/workflow.ts#L7). Exercise a single consumer topology. Verify no second submission after timeout, crash or lease expiry. |
| Accounting, later | Extend [dispatch limits](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/services/xverum_dispatch.py#L127) to cover AIP separately. Keep [Xverum credits](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/services/xverum_credits.py) and [USD accounting](https://github.com/YNWAforever/BuyerOS/blob/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9/services/api/buyeros_api/services/sales_accounting.py) distinct. Use a scoped reservation linked to authoritative CreativeMax receipts and release holds only on verified settlement. Test concurrent approvals and status-only mode. |

### What to request from the FIMMICK platform owner

- A sanitized staging discovery sample with protocol, permitted tool entry, field schema, guide and a completed response including the configured end-node key. No access keys in tickets.
- The owner and version of the selected workflow, downstream model and provider list, data retention, logging, and any side effects. Confirm whether the historical n8n pattern still applies.
- A named approved payer, tariff guarantee, budget limits, reliable lookup after an uncertain submit, and example charge and reversal records tied to the job.
- The conditions for disabling new calls while keeping receipt reconciliation online.

**Release decision today** — proceed with the local baseline and offline mapping. Keep live AIP disabled until the above evidence is available and a separately authorized trial succeeds.

