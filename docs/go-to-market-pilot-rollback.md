# Pilot rollback procedure

Use this on the approved pilot target. The local rehearsal at `3aba683ac` proves the same sequence on a disposable fixture; this page turns it into exact hosted steps with a check that fails loudly if a bundle stays open.

Fill the record table at the end while the rollback runs. Never paste credentials into this file.

## Before you start

| Field | Value |
|---|---|
| Pilot origin | `https://buyer-os-pilot.vercel.app` |
| Vercel project | `buyer-os-pilot` in team `ynwaforevers-projects` |
| Current deployment | record the deployment ID serving the alias |
| Previous deployment | record the last deployment that predates the bundles |
| Rollback owner | named person, reachable for the whole window |
| Entitlement values | copy the current `BUYEROS_CAMPAIGN_PROJECTS`, `BUYEROS_ORDER_FINANCE_PROJECTS`, `BUYEROS_CRM_PROJECTS` and `BUYEROS_UNIT_ACCESS_WORKSPACES` values so they can be restored exactly |

1. Run `node scripts/pilot-preflight.mjs` and keep the output. A rollback may not start from a failing preflight.
2. Identify the previous deployment:
   `vercel ls buyer-os-pilot --scope ynwaforevers-projects`
   Take the newest `Ready` deployment that predates the bundle release and keep its URL.
3. Announce the window to the pilot lead, note the UTC start time, and ask participants to stop submitting work.

## Rollback sequence

Run the steps in this order. Pausing writes before changing the landing keeps in-flight work recoverable.

1. **Pause new bundle writes.** Remove the bundle entitlements so the API stops serving campaign, CRM and order-finance writes and reads:
   delete `BUYEROS_CAMPAIGN_PROJECTS`, `BUYEROS_CRM_PROJECTS`, `BUYEROS_ORDER_FINANCE_PROJECTS` and `BUYEROS_UNIT_ACCESS_WORKSPACES` for both `preview` and `production` targets of the pilot project. Keep a copy of each value first.
   The deployed functions pick the change up on the next deployment, so continue immediately with step 2.
2. **Restore the previous shell.** `vercel promote <previous-deployment-url> --scope ynwaforevers-projects --yes`, then wait for the alias to report `Ready`.
3. **Verify the rolled-back state.** Run `node scripts/pilot-rollback-check.mjs` with the pilot URL, bypass, scope and one staging identity. It must print eight `PASS` lines:
   - anonymous traffic still hits the protection wall (`302`)
   - the previous shell loads behind the bypass (`200`)
   - a saved `/app/overview` link stays readable (`200`)
   - fixture routes stay absent (`404`)
   - the campaign and order-finance endpoints read `404` — a `401` there means a bundle is still mounted
   - the staging identity still signs in and the workspace directory still answers (`200`)
4. **Reconcile work that was already submitted.** Use the original request IDs recorded in the staff log. These reads are read-only and scoped to the pilot branch:
   ```sql
   select request_id, campaign_id, revision, recipient_id, state, reason
   from campaign_pilot.deliveries order by due_at desc limit 50;
   select request_id, event_id, recorded_at from campaign_pilot.receipts order by recorded_at desc limit 50;
   select request_id, state, remote_deal_id, reconciled_at from crm_pilot.handoffs order by approved_at desc limit 50;
   ```
   A request with a `prepared` or `queued` state and no receipt or remote ID is unfinished: record it, name an owner, and decide whether to resubmit after the window. A request with a receipt or remote ID is complete and must not be resubmitted.
5. **Record and publish.** Fill the record table, attach the preflight and rollback-check output, and send the outcome to the release owner. Keep the stable read routes and the additive schema in place during the rollback: do not drop `0079_pilot_bundles` or any earlier migration.

## Restoring the pilot

1. Re-add the recorded entitlement values for both targets, promote the bundle deployment again, and confirm `pilot-preflight.mjs` returns eight `PASS` lines.
2. Re-run `tests/e2e/gtmos-pilot-hosted.spec.ts` or the bilingual hosted checks before inviting staff back.
3. Confirm with the pilot lead that no unfinished request was lost, then reopen submissions in the same announcement channel.

## Record

| Field | Value |
|---|---|
| Window start (UTC) | |
| Announcement reference | |
| Rollback owner | |
| Current deployment | |
| Previous deployment | |
| Entitlement values removed | recorded in the operator's notes, not here |
| Preflight output | attached |
| Rollback-check output | attached, `8/8` required |
| Reconciliations performed | request IDs and outcomes |
| Unfinished requests and owners | |
| Restored at (UTC) | |
| Release owner sign-off | |
