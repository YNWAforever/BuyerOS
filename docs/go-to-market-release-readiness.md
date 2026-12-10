# Release readiness matrix

Every row names the check that proves it and where the evidence lives. `Open` rows need a named person, not more code.

## Core

| Check | Evidence | Status |
|---|---|---|
| Hosted routes reach the application and the API | Hosted route inventory: locales `200`, `/app` and `/app/overview` `200`, anonymous API `401`, fixtures `404` | Verified |
| Operator, reviewer and viewer sign in and read their scope | Hosted workspace directory `200` per role; hosted browser case; [authenticated pilot verification](./go-to-market-pilot-acceptance.md) | Verified |
| Saved links survive a shell change | Local rollback rehearsal and hosted rollback rehearsal both reopen `/app/overview` | Verified |
| Keyboard access | Hosted keyboard case: `Tab` across Overview tabs, `Enter` activates, `aria-current` follows | Verified |
| English and Traditional Chinese at 390 px | Hosted bilingual cases; no horizontal overflow | Verified |

## Overview review panel

The [panel delivery and verification record](./go-to-market-review-panel-plan.md) covers the new entry from GTM overview. Awaiting review, Unassigned prospects and Unknown fit all open in the panel. The built UI passed a synthetic Chromium rehearsal across operator, reviewer and viewer role views. All eleven R1 browser cases passed locally against disposable PostgreSQL, including the three-role handoff and the worker-persisted fit assessment. The same eleven cases passed on GitHub-hosted Ubuntu. The [acceptance record](./go-to-market-pilot-acceptance.md#review-panel-acceptance-run) identifies the tested revision and matching SSO-protected preview. Authenticated pilot verification and the uncoached staff comparison are open for this increment.

## Bigger releases

| Check | Evidence | Status |
|---|---|---|
| Marketing campaign drafting, approval, scheduling, dispatch-time suppression, receipt and reply handling | 41 local database tests plus the integrated Chromium chain; hosted Marketing view `200` with its window, source and denominators | Verified locally and hosted |
| Connected sales matching, handoff, delayed acknowledgement recovery | Local database tests and the integrated Chromium chain; hosted fixtures absent | Verified locally |
| Order and finance reconciliation, partial fulfilment and credit | Local database tests; hosted Sales & delivery `200` at revision 1 with SGD and USD figures | Verified locally and hosted |
| Optional bundles ship as schema, not fixture SQL | Migration `0079_pilot_bundles` with forced row-level security; bundle schema regression; isolated staging branch upgraded from `0072` | Verified |
| Bundles enable only by exact configuration | Entitlement parser refuses malformed values; routes mount only when entitled; default deployment still returns `404` | Verified |
| Rollback | Local rehearsal, hosted rehearsal `8/8` including bundle `404`s and restore, plus reconciliation queries | Verified |
| Preflight and rollback tooling | `scripts/pilot-preflight.mjs` `8/8`, `scripts/pilot-rollback-check.mjs` `8/8` and `6/8` when a bundle is left open | Verified |

## Open

| Gate | What is needed |
|---|---|
| Staff baseline and comparison | Run the sessions with the [baseline workbook](./go-to-market-baseline-sheet.xlsx) on this pilot, then fill Measures and Incidents |
| Agreed thresholds | Pilot lead sets numeric targets after the baseline |
| Cohort decision | Release owner reviews results, residual issues and owners, support readiness |
| Live campaign delivery | Approved sender, consent authority, provider account, receiving team, scheduling zone, spending limit, pause owner |
| Live CRM and operations connections | CRM, authorised service account, field owners, operational feed, finance owner, representative redacted cases |
| Live finance and any production backfill | Finance reviewer, authoritative payment source, trial identity and correction rules, separate approval |
| Production migration | `0079_pilot_bundles` is additive but running it on production needs its own authorisation |
| Hosted Chinese on a production cohort | The pilot proves it; the production cohort still needs its own check with real staff accounts |

## Current pilot facts

- Pilot origin `https://buyer-os-pilot.vercel.app`, protection on, automation bypass required for checks.
- Isolated Neon branch `pilot-0079-20261126` with the pilot workspace, project and three synthetic identities.
- Shared preview and production projects were not changed by this work; production still serves its own release.

## Final sweep

| Suite | Result |
|---|---|
| Local database suites (pilot bundles, entitlements, campaigns, dispatch, replies, CRM matching, CRM handoff, order finance, commercial records, API contract) | `57 passed` |
| Core shell and capability suites | `209 passed` |
| Hosted pilot suite (English, keyboard, Traditional Chinese) | `3 passed` |
| Hosted preflight and rollback checks | `8/8` each |

The local runner must export `BUYEROS_TEST_DATABASE_URL` alongside `BUYEROS_TEST_MIGRATION_CLUSTER_URL`. Without it the `migrated` fixture falls back to starting its own container, which the sandboxed test process cannot reach, and the migration test errors instead of running.

