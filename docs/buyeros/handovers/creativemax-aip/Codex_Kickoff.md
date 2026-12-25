# Codex kickoff · CreativeMax integration alongside BuyerOS stabilization

Use this prompt for a **new Codex task** in YNWAforever/BuyerOS. The handover lives on `docs/creativemax-aip-handover`. This parallel-work scope takes priority over the order of changes in the longer plan.

## Prompt

Implement the first offline CreativeMax integration slice for BuyerOS. Code and test it in your own worktree. Keep the stabilization checkout and its uncommitted work intact.

### 1. Establish an independent base

- Read the current AGENTS.md and any applicable nested instructions. Check Git status, worktrees and remote refs. Start from the latest verified origin/main in a fresh worktree on `codex/creativemax-advisor-offline` or an unused equivalent. If the task already has a clean isolated worktree on current main, use it.
- Read the handover from `docs/creativemax-aip-handover` at `docs/buyeros/handovers/creativemax-aip/`. Fetch that ref if necessary and use git show or git archive to a temporary directory. Keep the handover branch separate from the implementation history. Read the plan, specialist brief, seller playbook, demo and tests. Run the 13 tests there as a reference.
- Identify shared files in active stabilization before editing. Never reset, clean, stash, switch or amend somebody else's work. If a target overlaps, complete the independent modules and document the smallest remaining integration patch.

### 2. Build the independent slice now

- Use the existing `sales-outreach` skill. Add a strict, typed projection and parser in `services/api/buyeros_api/sales/aip_advice.py` and a provider interface with a deterministic fake in `services/api/buyeros_api/providers/creativemax_mcp.py`. Match current architecture if paths have moved. No registered live client, production endpoint, default capability, database migration or outbound transport.
- The server-side boundary takes a versioned, authorized snapshot. Release only one supporting buyer observation, one approved and releasable offer fact, local aliases, language and allowed angles. Keep scope, grant, versions and recipient binding local. Reject ephemeral Drive data, stale or inferred evidence, personal details, extra fields, raw documents, arbitrary links and unsupported results. Do not relax native output authority.
- Model the proposed tool envelope, pending history handle, bounded status readback, wrong-token failure, duplicate prevention and uncertain submission. Use only synthetic inputs. No automatic re-submission. Never treat model output as a charge receipt, approved claim or action.
- Build an isolated React comparison component under `features/live/drafts/aip-advice.tsx` with typed props, a synthetic fixture and no automatic requests. Show local and suggested first-touch copy in English and zh-HK with the source references outside the customer text. Support pending, unavailable, rejected and stale states. Label the simulation clearly. An explicit Apply emits an unsaved edit only for a current, clean, authorized draft. Cancel preserves the original.
- Add focused backend and UI tests using existing test conventions. Test both languages, source changes, tenant/actor mismatch, absent consent, invalid output, stale contacts, dirty edits, reply suppression, duplicate requests, uncertain cost, unchanged approval state before Save, and zero external calls. Keep tests discoverable and report the exact discovery delta. Run the new tests explicitly. Keep existing CI counts and checks intact.

### 3. Coordinate the shared integration separately

- Leave the live editor, grounded-template.v1 renderer and validator, draft service, route registration, worker/outbox, billing, auth, deployment and CI configuration unchanged in this independent slice. Do not change Playwright configs. If a dependency is missing, provide a narrowly scoped adapter or fixture.
- Describe the follow-up patch for `features/live/drafts.tsx`, default-off capability, versioned clean renderer, native Save with revision checks, grounding review, invalidation of prior approval, reload and disabled-state regression tests. Refresh against stabilization and agree on test-count changes before that shared patch. No merge or deployment.
- Use local synthetic fixtures only. No CreativeMax, n8n, Exa, Xverum, CRM, Drive, mailbox, customer-data or paid model calls. Make no changes to other repositories. No push without separate authorization.

### 4. Return evidence

Report the base SHA, branch, files changed, commands, pass/fail/skip counts, one EN and one zh-HK example, any shared-file conflicts, CI discovery delta and remaining work. Separate reference-kit results from tests of the new implementation. Include the requirements for any future live pilot — verified catalogue and tariff, approved payer and data release, durable deduplication and reconciliation, actual receipts and an explicit rollout decision. Stop with the live path disabled.
