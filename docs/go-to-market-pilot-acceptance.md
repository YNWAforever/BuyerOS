# Go TO Market OS pilot decision record

## Release evidence

| Item | Verified evidence or open decision |
|---|---|
| Production deployment record | GitHub recorded deployment `7934963908` as successful on 20 November 2026 at 06:22 UTC. Its commit `6ccbfba738b9526c5f6296eee3b7c5386b92583f` matched remote `main` when checked on 25 November 2026. [GitHub deployments](https://github.com/YNWAforever/BuyerOS/deployments) |
| Latest preview and promotion records | Preview `7991174219` succeeded at `f88592a04a068b8848e3f0d193983fbc1f429fff`. The latest listed production promotion `7968782685` was waiting at `6ccbfba73`. The completed runtime-readonly record `7968465216` references that same production commit. These records establish deployment metadata for their respective commits. [GitHub deployments](https://github.com/YNWAforever/BuyerOS/deployments) |
| Local feature candidate | The integrated run used `405a142278db4bb252e4b0827d0c139b0aa7354f` with Git tree `0165c46325be26d90f28440eba4d2685d1eb3a94`. Hosted runtime identity and feature settings still need direct verification on the approved target. |
| Contract and regression checks | Generated client matched the OpenAPI contract, 209 core checks passed, and nine API checks passed. The normal app returned 404 for the checked local campaign, CRM, finance and rollback routes. |
| Integrated local regression | Forty-one PostgreSQL tests passed across approvals, dispatch, replies, CRM, finance, commercial records and API boundaries. Eight built Chromium journeys passed on one disposable fixture in this order: campaigns, connected sales and finance, Overview, then rollback. The build, TypeScript and scoped lint passed. |
| Supplemental browser regression | Four Chromium tests passed on the integrated candidate. They verified mobile reviewer entry, role-specific empty-workspace guidance, bilingual retained-shell navigation, and project search with keyboard focus, scoped results and discussion access revocation. |
| Pilot schema migration | Migration `0079_pilot_bundles` creates the marketing, CRM and order-finance tables (`campaign_pilot`, `crm_pilot`, `ops_pilot`) with forced tenant row-level security, so the bundles no longer depend on fixture-only SQL. The fictional provider stores stay in fixture files and are excluded from the migration. The hosted staging database is still at `0072_turn_event_boundaries`, so enabling an optional bundle there needs this migration applied under its own approval. |
| Rollback rehearsal | `3aba683ac` restored the previous shell through the local capability response, reopened exact saved records, paused both fictional connectors and reconciled their outstanding receipts. The hosted rollback target and owner await confirmation. [Rehearsal](./go-to-market-rollout-rehearsal.md) |
| Pilot approval | Staging scope and role assignments are selected below. The candidate preview URL, provisioned workspace and unit IDs, named staff identities and release approval still need to be recorded. |
| Candidate preview | `6ab8688a4` is deployed as protection-retained preview `buyer-ppy8udmzg`. Pages return `200`, the API returns `503` without a staging database, and fixture routes return `404`. Authenticated verification still needs an isolated staging API, database and identities. |
| Staff baseline, follow-up and cohort decision | Open. The local fixtures provide automated checks. Staff completion, elapsed time, support cases and agreed rollout thresholds await measurement. |

## Hosted production check

On 25 November 2026 at approximately 20:45 HKT, anonymous GET requests to `https://buyer-os-nu.vercel.app` returned the results below. The regression suite `tests/deployment/vercel-runtime.mjs` then passed four of four checks. The run used no credentials, wrote no data and called no provider.

| Hosted path | Observed response |
|---|---|
| `/` | `307` to `/zh-HK`, the canonical marketing locale |
| `/zh-HK` and `/en` | `200` marketing pages, no SSR error shell |
| `/app` | `200` workspace shell |
| `/app/overview`, `/app/operations`, `/app/settings` | `200` application shell |
| `/auth/callback` | `200` |
| `/v1/workspaces` | `401` without a bearer |
| `/fixture/frontend`, `/fixture/lead-counts`, `/fixture/rollout-rollback` | `404`, so the local fixture server is absent |
| Campaign overview and order finance for the fixture workspace and project | `404`, so pilot entitlements stay closed on the hosted release |

The deployment regression previously expected the application shell at `/` with the legacy title. The public root now serves the marketing site and redirects to `/zh-HK`, so the suite verifies that redirect and the marketing page, while `/app` and `/auth/callback` keep the application-shell assertion. Authenticated inventory as operator, reviewer and viewer, and any check of the new overview views, still require the candidate deployment and staging identities. [Hosted regression](<./tests/deployment/vercel-runtime.mjs>)

## Candidate preview deployment

Commit `6ab8688a4` was built locally and deployed as a protection-retained Vercel preview on 25 November 2026 at approximately 22:17 HKT. The production alias was not changed: `https://buyer-os-nu.vercel.app/` still returns `307` to `/zh-HK` and `/app` still serves the previous shell.

| Item | Value |
|---|---|
| Preview | `https://buyer-ppy8udmzg-ynwaforevers-projects.vercel.app` |
| Deployment | `FNuYq39VNzNFfNgpRQmfR41CfSaA` in project `buyer-os`, team `ynwaforevers-projects` |
| Source | `6ab8688a4`, built with `node scripts/run-vercel.mjs build` and deployed with `vercel deploy --prebuilt` |
| Artifact identity | The served chunk `/_next/static/chunks/app-workspace-CQtYzew7.js` has SHA-256 `6D6F404692E42BCA…`, matching the local build output, and contains the Overview view labels. A manual deployment has no git association, so this artifact match stands in for a commit link. |
| Protection | Anonymous requests to every path return `302` to Vercel SSO. Reads below used the deployment protection bypass. |

| Preview path | Response |
|---|---|
| `/zh-HK`, `/en` | `200` marketing pages |
| `/app`, `/app/overview`, `/app/operations`, `/app/settings`, `/auth/callback` | `200` application shell |
| `/v1/workspaces` and the campaign and finance endpoints | `503` `READ_DISABLED`, because the preview has no staging database or live-read setting |
| `/fixture/frontend`, `/fixture/rollout-rollback` | `404` |

The preview proves the accepted artifact deploys and serves the new routes on hosted infrastructure, and that fixture routes stay absent. It does not provide authenticated operator, reviewer or viewer evidence, and it serves no live Overview data, because the preview has no isolated staging API and database. Those remain the next hosted step.

## Isolated staging branch

An isolated Neon branch carries the pilot schema without touching the existing staging branch. The source project is `BuyerOS-discussion-QA` (`aged-band-39886771`); the branch is `pilot-0079-20261126` (`br-morning-voice-b3aysyiv`), created 26 November 2026 and kept for the staging API.

| Check | Result |
|---|---|
| Migration | `alembic upgrade head` ran from `0072_turn_event_boundaries` to `0079_pilot_bundles` on the branch only |
| Pilot tables | 14 tenant tables across `campaign_pilot`, `crm_pilot` and `ops_pilot`, every one with row-level security enabled and forced |
| Fictional stores | absent, and the runtime role holds no grants on the fictional tables |
| Runtime grants | `buyeros_api` holds grants on all 11 tables the bundles read or write |

Wiring this branch into a staging API needs a Vercel preview environment change, and authenticated verification needs the pilot identities. Both remain open decisions. Drop the branch with `neonctl branches delete pilot-0079-20261126 --project-id aged-band-39886771` when its evidence is no longer needed.

## Pilot deployment

The isolated staging branch is wired to a separate Vercel project, so the shared preview and production projects keep their settings.

| Item | Value |
|---|---|
| Project | `buyer-os-pilot` in team `ynwaforevers-projects`, created 26 November 2026 |
| Stable URL | `https://buyer-os-pilot.vercel.app`, currently the promoted fully built deployment |
| Variables | `BUYEROS_DATABASE_URL` (encrypted, isolated branch), `BUYEROS_LIVE_READ_ENABLED=true`, `NEXT_PUBLIC_CONVERSATION_HOME=true`, for this project only |
| Checks | `/app` and `/app/overview` return `200`; `/v1/workspaces` returns `401 UNAUTHENTICATED` instead of the earlier `503 READ_DISABLED`; `/fixture/frontend` returns `404` |

The repository deploys two services, so a `--prebuilt` upload publishes only the application service and the API answers `SERVICE_UNAVAILABLE`. A full build publishes both services and is the deployment the alias holds. `.vercelignore` now excludes the local runtime store, which had pushed the upload past the 10 MB request limit.

Signing in still needs the pilot identities, and runtime database reachability is only proven once an authenticated read succeeds. [Pilot deployment](https://buyer-os-pilot.vercel.app)

## Authenticated pilot verification

Neon Auth is enabled on the isolated branch, so the pilot deployment can verify real sessions. Three synthetic staging identities exist: `operator@pilot.example.test`, `reviewer@pilot.example.test` and `viewer@pilot.example.test`. Their tokens use EdDSA over the branch JWKS, with issuer and audience equal to the branch auth host. The strict trust settings were recorded for exact issuer, audience and JWKS, `BUYEROS_ENVIRONMENT=preview`, and the pilot origin was added as a trusted auth domain.

The pilot scope was provisioned on the branch: workspace `GTM Northwind Pilot` (`e5688e03-a75c-533f-8375-49fc242c0ab4`), project `Northwind exports` (`49d06464-d594-5170-afa9-fba2ae120af6`), and one active membership per identity with `operator`, `reviewer` and `viewer` roles.

| Check | Result |
|---|---|
| Anonymous request | `401 UNAUTHENTICATED` |
| Authenticated request without membership | `200` with an empty workspace list and `data_mode: live` |
| Workspace directory per role | `200`, listing `GTM Northwind Pilot` for operator, reviewer and viewer |
| Project read per role | `200` for the provisioned project |

Two findings matter for hosted activation.

1. The API must connect with the branch runtime role, not the database owner. With the owner DSN the workspace directory function refused the actor (`trusted canonical actor binding required`) and the request failed with `500`. Rotating the branch-local `buyeros_api` credential and pointing `BUYEROS_DATABASE_URL` at that role made the same call succeed.
2. The marketing, CRM and finance endpoints still return `404`, because their entitlements are only set in process state by the local fixture server. A hosted deployment has no supported way to enable them, so staged bundle activation needs an environment-driven entitlement before hosted verification of those views is possible.

[Auth trust contract](./buyeros/runbooks/auth-trust.md)

## Bundle entitling

Optional bundles are enabled by exact configuration instead of fixture-only process state. `BUYEROS_CAMPAIGN_PROJECTS` takes `workspace:project` pairs, `BUYEROS_ORDER_FINANCE_PROJECTS` and `BUYEROS_CRM_PROJECTS` take `workspace:project:unit:connection`, and `BUYEROS_UNIT_ACCESS_WORKSPACES` names the workspaces whose project unit access is served. A malformed or non-UUID entry refuses startup, and each bundle's routes are mounted only when its entitlement is configured, so the default deployment still returns `404` for them.

On the pilot, all three variables point at the provisioned workspace and the synthetic unit and feed connections. Hosted verification as operator and viewer:

| Endpoint | Result |
|---|---|
| `GET /projects` | `200`, one project with `email_campaigns: true` |
| `GET /email-campaigns/overview` | `200`, Singapore period for the current month with zero scheduled messages |
| `GET /order-finance?summary=true` | `200`, `revision 1`, status `current`, SGD 640.00 and USD 70.00 across two confirmed orders |

Both endpoints also return `200` from the stable pilot URL `https://buyer-os-pilot.vercel.app` after the promoted build finished.

The unit grant seed first produced one grant for a single membership, which hid the project from the other roles; issuing one grant per active membership fixed the scoped read. [Entitlement parser](<../../services/api/buyeros_api/services/pilot_entitlements.py>) · [Entitlement tests](<../../services/api/tests/test_pilot_entitlements.py>)

## Hosted browser journey

The pilot also passes real browser journeys at 390 px, in both languages. A staging viewer signs in through the app's own email form, selects the pilot workspace, business unit and project, and reads both bundle views on `https://buyer-os-pilot.vercel.app`.

| Step | Observed |
|---|---|
| Sign-in | The app's email and {{PASSWORD_ibpep5hb}} form signs the staging viewer in and returns to `/app` |
| Scope | Workspace `GTM Northwind Pilot`, business unit `Northwind Exports`, project `Northwind exports` |
| Marketing | Singapore reporting window with the source line `Fictional email provider` and an empty-period message, because the pilot has no scheduled campaign |
| Sales & delivery | `Source · Pilot ERP and finance · Last confirmed 11/24/2026, 10:00:00 AM`, SGD 1,800.00 forecast, SGD 1,400.00 booked, SGD 700.00 invoiced, USD row retained, and `Confirmed orders awaiting fulfilment · 2 / 2` |
| Traditional Chinese | The same scope renders as 市場拓展總覽, with 摘要, 市場推廣 and 銷售及交付, 貨幣/預測/已接單/已開票 columns, 已確認且尚欠交付的訂單 · 2 / 2, and no horizontal overflow |
| Layout | No horizontal overflow in either language |

Traditional Chinese starts from the stored locale before the session begins, because the mobile account menu keeps the language control out of reach of an automated click.

The run also fixed how the pilot is served: sign-in needed `BUYEROS_NEON_AUTH_ROUTE_ENABLED=1`, `BUYEROS_NEON_ENVIRONMENT`, a cookie secret and the matching public origin, and the new shell needed the sales-skills admission for the pilot workspace. The journey runs from the stable alias because the server refuses any origin other than the configured one.

Vercel deployment protection stays on for the pilot: anonymous requests receive `302` to the SSO wall. Automated runs supply a 32-character automation bypass through `VERCEL_AUTOMATION_BYPASS_SECRET`, which the config sends as `x-vercel-protection-bypass` with `x-vercel-set-bypass-cookie`. The value lives only in the Vercel project settings and the operator's environment, never in the repository. Both hosted cases still pass with protection enabled. [Journey](<tests/e2e/gtmos-pilot-hosted.spec.ts>) · [Config](<playwright.gtmos-pilot.config.ts>)

## Hosted rollback

[The pilot rollback procedure](./go-to-market-pilot-rollback.md) gives the exact hosted order: pause the bundle entitlements, promote the previous deployment, then run `scripts/pilot-rollback-check.mjs`. That check requires eight passes, including `404` on both bundle endpoints, and reports a `401` as a failure because it means a bundle is still mounted. Reconcile unfinished work by original request ID with the read-only queries in the procedure, and keep the stable read routes and migration `0079_pilot_bundles` in place while the shell is rolled back.

The checker was exercised against the live pilot before shipping: with the bundles still open it correctly reported `6/8` and named both endpoints, so a failed rollback cannot pass silently.
## Pilot selection

Use a protected Vercel preview of the accepted candidate, backed by an isolated staging API and database. Use one staging workspace named **GTM Northwind Pilot**, with one business unit named **Northwind Exports** and redacted Northwind evidence. Begin with core workspace verification and staff baseline tasks. Keep Marketing and Connected sales separately gated until their owners approve the corresponding evidence. Use fictional connectors for the hosted rehearsal.

Assign the operator seat to Sales Operations, the reviewer seat to the commercial review lead, and the viewer seat to a read-only pilot participant. Assign rollback ownership to the BuyerOS release lead. These are role assignments. The release lead must record named people and provision their separate staging identities before the run.

The available preview at `f88592a04` returns a redirect to Vercel SSO for `/app/overview`. It can serve as a prior-release reference after the release lead verifies its compatibility and access. The pilot target is a protected preview of the accepted candidate and requires an approved deployment or an existing matching URL. Capture the specific prior release and landing target before changing admission. [Preview deployment](https://github.com/YNWAforever/BuyerOS/deployments)

## Order of verification on the approved target

| Sequence | Responsible role | Evidence to capture |
|---|---|---|
| 1. Identify the current release | Release and rollback owners | App, API and worker release identifiers, capability settings, target workspace and unit, and the verified previous release and landing route. Record the fixture or redacted record set staff may use. |
| 2. Run the baseline on the current shell | Pilot lead and participants | Observe the same core tasks listed below before the cohort changes. Record role, locale, viewport, input mode, outcome and time for each attempt. |
| 3. Verify core access and readback | Operator, reviewer and viewer | Reopen a saved bookmark, create a reviewed Northwind preparation using two exact source revisions, then reopen the preparation and original shared thread in a second authorized session after reload. Verify keyboard navigation, desktop and mobile layouts, English and Traditional Chinese, and removal of access where expected. |
| 4. Verify optional bundles | Marketing, CRM and finance owners | Record the workspace and project entitlements independently. Verify the source, reporting window, units and denominators for each enabled view. Capture out-of-scope direct-link behavior. |
| 5. Verify rollback | Rollback owner and fixture operator | Restore the previous landing, pause new submissions, reconcile committed requests using their original IDs, and reopen the prior bookmark, exact preparation, pending campaign and CRM handoff. Record unresolved items and their owner. |
| 6. Decide whether to widen | Release owner and pilot lead | Compare baseline and pilot for the same tasks. Review every safety exception and unresolved request. Record agreed targets, disposition, cohort scope and support readiness. |

## Staff onboarding

[The pilot quick start](./go-to-market-pilot-quick-start.md) gives staff the daily path, how to read each reporting window and currency, the common questions, and what must be reported immediately, in English and Traditional Chinese. The hosted browser suite also proves the views work from the keyboard alone: tab order moves from Summary to Marketing, Enter opens the view, and the active tab carries `aria-current`.
## Staff observation sheet

Use [the baseline workbook](./go-to-market-baseline-sheet.xlsx) for the staff session: Instructions, Observation log, Measures, Incidents and Approvals. The log has dropdowns for phase, role, task, locale, viewport, input, outcome and abandoned drafts. The Measures sheet counts eligible, completed, completion rate, median seconds, manual lookups, abandoned drafts, support cases and recovered requests per phase, and shows Met or Gap once a target is entered. The Incidents sheet turns any non-zero wrong-record write, duplicate effect, unauthorised disclosure or suppressed-recipient send into a stop signal.

Run `node scripts/pilot-preflight.mjs` first with the pilot URL, automation bypass, scope and one staging identity; it prints eight checks and must show 8/8. Regenerate the workbook with `python scripts/build-baseline-sheet.py` if its columns change; it now carries ten tasks, including the two extra lists, and the queue instruction row.

Duplicate one row per attempt. Use participant aliases and record IDs that the approved workspace may retain. Attach evidence references where an observer needs to explain a decision or recovery outcome.

| Phase | Participant alias and role | Task | Shell, locale, viewport, input | Uncoached outcome | Seconds | Manual lookups | Abandoned draft | Support case | Repeat requests | Result or reconciled request ID | Observed side effects |
|---|---|---|---|---|---:|---:|---|---|---:|---|---|
| Baseline or pilot |  |  |  | Complete, incomplete or ineligible |  |  | Yes or no |  |  |  |  |

Core tasks are opening the prior bookmark and scoped queue, selecting the Northwind prospect and two exact sources, saving the reviewed preparation, and reopening the output and origin in a second authorized session. The two extra lists add clearing an unassigned prospect from its queue and identifying the unknown-fit record that needs assessment; record which list each attempt used in Notes. Optional tasks are reviewing campaign exclusions and assigning a reply, matching a same-name CRM company and reconciling an acknowledged handoff, and explaining the partial shipment and credit from source documents. Record ineligible tasks separately from incomplete attempts. Record an attempted recovery once per original request ID.

| Measure | Baseline | Pilot | Agreed target |
|---|---|---|---|
| Uncoached completion per task | Completed / eligible attempts | Completed / eligible attempts | Pending baseline |
| Elapsed time per task | Median seconds for completed attempts and sample size | Median seconds for completed attempts and sample size | Pending baseline |
| Manual lookups after handoff | Total and eligible attempts | Total and eligible attempts | Pending baseline |
| Abandoned drafts and support cases | Counts and eligible attempts | Counts and eligible attempts | Pending baseline |
| Resolved recovery | Original requests reconciled / requests requiring recovery | Original requests reconciled / requests requiring recovery | Pending baseline |
| Wrong-record writes, duplicate effects, unauthorized disclosures, sends to suppressed recipients | Count each incident type and record the exposed attempts | Count each incident type and record the exposed attempts | Zero observed for each incident type in the release checks |

## Review panel acceptance run

The Overview panel and its three lists are verified without a database by `node --test tests/gtmos-queue-browser.test.mjs`. Their server-side acceptance runs on any host where Docker is reachable **by child processes**, because the local API fixture starts and removes its own disposable `postgres:16` container.

To reproduce the CI run from the repository root on Linux with Node 24, pnpm and uv installed:

```sh
pnpm install --frozen-lockfile
uv sync --frozen --project services/api
uv sync --frozen --project services/worker
pnpm exec playwright install --with-deps chromium
export NEXT_PUBLIC_CONVERSATION_HOME=true BUYEROS_STRICT_INTEGRATION=1 BUYEROS_E2E_FRONTEND=vercel-built
node scripts/run-vercel.mjs build
pnpm run test:gtmos-r1
```

Do not set `BUYEROS_TEST_DATABASE_URL`: the fixture refuses an externally supplied database unless it carries its own verified target receipt, and a rejected fixture would make the run look like a product failure. The config supplies the rest of the environment, including the R1 seeding and the reviewer/operator/viewer fixtures.

The R1 suite has eleven cases in eight files. The [R1 CI job](../.github/workflows/buyeros-ci.yml) installs the locked API and worker environments, builds with the redesigned shell enabled, and runs all eleven serially on Ubuntu. Its `gtmos-r1-review-panel-<sha>` artifact contains the checkout commit, discovery inventory and JUnit results. Acceptance requires eleven passing cases with the same identities as discovery.

The [handoff cases](../tests/e2e/gtmos-r1-handoff.spec.ts) check the namesakes on page two, position 22, the pinned preparation revision across three signed-in roles and the count after preparation review. The [queue cases](../tests/e2e/gtmos-r1-review-queue.spec.ts) compare the ordered buyer IDs and total with Results, then check snapshot recovery, cancellation with an unsaved note, focus after review and a project switch during a pending read. A clean workbench fixture has 24 unassigned prospects and 22 with unknown fit. The assignment case reads the starting count and uses the version returned by the assignment to restore the buyer.

The persisted-fit case starts in a separate project with two unassessed buyers. While the operator is in Studio, the [worker fit graph fixture](../services/worker/tests/fixtures/review_queue_fit.py) evaluates stored fictional evidence and reads back the committed verdict, buyer ID and evidence ID. Returning to Overview must lower **Unknown fit** from two to one and focus the adjacent buyer. Full Results must show that same buyer as its only row.

On 2026-12-01, the Ubuntu WSL run passed all eleven discovered cases across eight files against disposable PostgreSQL, with zero failures, errors or skips. The first run identified an assignment test that read the loading indicator before the count arrived. The full rerun passed after the test waited for a numeric count. The [local evidence bundle](../artifacts/gtmos-r1/local-r1-2e0abf7922b8.zip) contains the source fingerprint for the worktree based on `9cde8b251`, runtime versions, Playwright inventory and matching JUnit results. GitHub Actions attempt 2 passed the same eleven cases with zero failures, errors or skips on Ubuntu 24.04. The artifact binds the inventory and JUnit results to merge revision `a7623d384`. [Hosted R1 job](https://github.com/YNWAforever/BuyerOS/actions/runs/46498285723/job/142386873615) · [Acceptance artifact](https://github.com/YNWAforever/BuyerOS/actions/runs/46498285723/artifacts/15450549628)

The [PR candidate preview](https://buyer-elaxgehzo-ynwaforevers-projects.vercel.app/app/overview) was built from head `fb4c1a211`, which shares Git tree `498797af8821b398232f042ad2056ed98ac55b16` with the tested merge revision. On 2026-12-01, an anonymous GET to `/app/overview` returned HTTP 302 to Vercel SSO. Vercel identifies that deployment as `dpl_AFEUH3uYoeZHSsCiYzwLARkJiiTv` in the shared `buyer-os` project. The selected staff environment is the separate `buyer-os-pilot` project in `ynwaforevers-projects`. Its [stable Overview](https://buyer-os-pilot.vercel.app/app/overview) returned HTTP 302 to Vercel SSO and resolved to ready deployment `dpl_GV3qGcxebvrTW8RLiLUi16tGGmWe`. Use that immutable deployment as the baseline and rollback target. On 2026-12-01, a clean checkout of `fb4c1a211` was deployed in `buyer-os-pilot` as preview `dpl_8DKKqwfJAHLAepqoyvK2A1XJB8T7`, with both app and API services. Use the [isolated candidate Overview](https://buyer-os-pilot-r1-fb4c1a211.vercel.app/app/overview) for the redesign. This deployment binds its public and expected sign-in origins to that exact alias. The same origin was added to the existing isolated Neon pilot branch's trusted domains. Anonymous Overview redirected to Vercel SSO. Through Vercel protection, Overview and the session endpoint with no session cookie returned 200, the projects API returned 401 `UNAUTHENTICATED`, and the fixture route returned 404. The hosted staging-role sign-in and queue read remain pending.

Use the existing GTM Northwind Pilot workspace `e5688e03-a75c-533f-8375-49fc242c0ab4` and Northwind exports project `49d06464-d594-5170-afa9-fba2ae120af6`. The BuyerOS release lead owns release and rollback. Use the three documented synthetic role accounts for technical rehearsal. For the comparison, assign a Sales Operations operator, a commercial review lead and a read-only pilot user to perform the same tasks in both sessions. Keep the baseline in place while preparing the candidate preview. Before recording staff results, verify the isolated app, API and worker release identities, unit and authenticated queue access, and record the actual participants’ aliases in the observation sheet.

## Approvals to record

| Decision | Values awaiting approval |
|---|---|
| Hosted verification | Target environment and release identity, workspace and unit, role participants, release owner and rollback owner |
| Live finance and backfill | Finance reviewer, authoritative payment source, trial identity and correction rules, and separate approval for any production backfill |
| Live campaign delivery | Sender, consent authority, provider account, receiving team, scheduling timezone, spending limit and pause owner |
| Live CRM and operations connections | CRM, service-account reference, per-field owners, approved operations feed, finance owner and redacted representative cases |
| Cohort change | Staff results, thresholds, rollout scope, support owner, outstanding issues and their owners, and hosted rollback evidence |
