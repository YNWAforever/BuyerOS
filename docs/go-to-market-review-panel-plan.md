# From the GTM overview to a reviewed preparation

An operator opens **Awaiting review**, picks the right Northwind company from two similarly named prospects, checks its evidence, and prepares a follow-up in Studio. A reviewer opens the exact preparation revision. A viewer reopens the shared result. The operator returns to the same filtered queue and sees the current review count. Ship this as one pilot increment.

## Starting point

The [interactive design](go-to-market-os.html) shows the worklist beside the selected record. The [live overview](../features/live/overview.tsx) currently shows six counts and opens a filtered destination. The [queue contract](../services/live/work-queue.ts) already identifies the exact filter for each count. The [buyer dossier](../features/live/buyer-detail.tsx), [Studio prospect context](../features/live/conversation/prospect-context.tsx), and [preparation editor](../features/live/lead-workflow/preparations-panel.tsx) already implement the record and review actions. The [three-role browser rehearsal](../tests/e2e/gtmos-r1-handoff.spec.ts) covers the handoff from a known prospect. The missing connection is choosing the prospect in the overview and keeping that place through the handoff.

## Delivery order

| Work | Deliverable | Acceptance |
|---|---|---|
| Queue and selection | Open the first page of the existing scoped buyer snapshot for **Awaiting review** inside the overview. Use its review predicate, ordering and stable buyer IDs. Keep the existing destination link for the full results list and the other five categories. | The fixture’s matching buyer IDs and total agree with the Results snapshot at the same data state. A delayed response from the previous project cannot populate the new list. A failed read offers a retry and an empty queue says so. |
| List and dossier | Keep the list beside the selected dossier on desktop. At 390 px, open the selected record as a detail view with a return to its row. Preserve the selected ID and filter in the scoped URL and restore position and focus on Back. | Two prospects with the same trading name open different evidence. Reload and Back reopen the intended record and list. A revoked or unavailable record leaves the permitted list usable. Exercise English and Traditional Chinese with touch and keyboard. |
| Studio, review and return | Carry the existing prospect ID, revision and approved source references into Studio. Reuse the native preparation save and review links. Carry a scoped return destination and refresh queue membership after a review decision. | The operator retries an interrupted save and gets the same preparation ID. The reviewer sees the pinned revision, the viewer can read the shared result, and a project switch clears the old selection. A preparation approval changes the buyer review count only if the underlying buyer review state also changed. |

## Pilot decision

Extend the existing three-role rehearsal to start and end at the overview, including a buyer beyond the first page. Record the record IDs, revisions, count before and after, and actual focus target. Run against the built app and a disposable fixture, then repeat the same journey with the selected staff on the protected pilot. Use the [baseline workbook](go-to-market-baseline-sheet.xlsx) to compare uncoached completion, time, and extra searches with the current route. The pilot lead sets targets from the baseline and the release owner decides whether to widen the cohort. The [readiness matrix](go-to-market-release-readiness.md) tracks the independent decisions on campaign delivery, CRM, finance and production migration.
