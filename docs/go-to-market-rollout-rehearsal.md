# Go TO Market OS rollout rehearsal

The local rehearsal checks that a workspace can return to its previous landing page while keeping reviewed records and unresolved connector requests available. It uses an owned disposable PostgreSQL instance, the built browser app, fictional CRM and email connectors, and fixture identities.

## Before hosted rehearsal

Record the deployed app and API commits, previous landing target, rollout and rollback owners, approved workspace and unit, and staff accounts for the operator, reviewer and viewer. Inventory core, marketing and connected-sales entitlements. Record the separate dispatch and connector pause controls. Capture redacted examples and current role-specific access before any change. Leave the release gate open until the designated release owner confirms the target and the scope.

Use the existing workspace landing first. Offer the new Overview and Studio to the core pilot cohort after the operator, reviewer and viewer verify their scoped paths. Enable optional marketing and connected sales separately after their owners verify permissions, source evidence and recovery. Migration `0079_pilot_bundles` adds the marketing, CRM and order-finance tables as additive tenant tables, so enable a bundle only after the target database is upgraded and the matching entitlement is on. Update onboarding and support with the actual navigation and approved escalation contacts before changing the default for a cohort. Use the [pilot decision record and observation sheet](./go-to-market-pilot-acceptance.md) to capture these approvals and staff evidence.

## Workspace overview

- **Summary** opens the daily work queue, project progress, profile and usage. Use the queue links to open the scoped work behind each count.
- **Marketing** follows the project's campaign entitlement. Its reporting period uses Singapore calendar dates with an exclusive end. The denominator is scheduled messages due in that period, with their latest recorded status. Replies count accepted messages with at least one reply. Use Outreach to inspect the campaign or reply.
- **Sales & delivery** follows the project's order and finance entitlement. Read forecast, bookings, gross and net invoicing, credits, and collected cash separately in the displayed transaction currencies. The fulfilment count covers confirmed orders at the indicated source time. Open order and finance evidence to inspect the same revision. During a feed outage it is labelled with the last confirmation time.

## Local acceptance

Use `playwright.gtmos-r5.config.ts` with the built app and the existing owned fixture protocol. The suite uses the normal handoff route to create and review a preparation from two pinned source revisions. It recovers an interrupted save, verifies the viewer’s read-only access, and reopens the output and origin in Traditional Chinese at 390 px.

The rehearsal prepares one pending request and one provider-committed request with a missing acknowledgement for each fictional connector. The fixture administrator pauses new writes and removes that workspace from sales admission. Verify all of the following against the same environment and database.

- An existing `/app` bookmark opens the previous landing. An explicit `/app/overview` link still opens the daily queue.
- The reviewed preparation retains its exact revision and original shared discussion. The viewer can open both and cannot edit them.
- The pending campaign retains the original request and remains prepared. The committed delivery reconciles to one receipt under the original request ID.
- The pending CRM request remains queued. The committed CRM deal reconciles under its original request ID and keeps its approved comparison.
- The fixture records zero live provider operations and zero live send events.

## Pilot evidence and rollback

Use the same tasks and evidence prompts at baseline and during the pilot. Record one row per attempt with the workspace and unit, role, shell, locale, input method, viewport, completion without coaching, elapsed time, handoff searches, abandoned drafts, support case ID where applicable, repeated attempts, final request and record IDs, and observed side effects. Report the sample size and denominators alongside task completion and reconciliation rates. Set numeric thresholds with the pilot lead after baseline observations. Count wrong-record writes, duplicate effects, unauthorized disclosures and sends to suppressed recipients explicitly.

During a rollback, pause new dispatch and connector submissions before changing the workspace landing. Reconcile previously submitted requests by original ID. Reopen a pre-pilot bookmark, a pilot preparation and its origin, a pending campaign, and the prior CRM handoff. Keep the stable read routes and additive data available. Record any unresolved request and its owner. Restore writes or widen the cohort only after the responsible owners review the captured evidence.
