# BuyerOS Studio · Follow-up cockpit

The follow-up cockpit opens from **Today** in the existing conversation. It does not leave the chat or send an email.

## What appears

- **Due now**: scheduled follow-ups for today or earlier, plus buyer replies that need sender or signal review.
- **Upcoming**: future follow-up dates, earliest first.
- **Needs a date**: active opportunities without a follow-up date.
- **Quiet for 14 days**: unscheduled opportunities whose latest confirmed update is at least 14 days old.

The summary shows current work, active opportunities, upcoming dates and follow-ups completed during the last seven days. Won and lost opportunities are excluded.

## Next best action

**Next best action** picks one owned reply, due or overdue follow-up, quiet opportunity or undated opportunity. Reply review comes first when its priority score is highest. Otherwise the highest-ranked ready item explains why it appears:

- A buyer reply offers **Review reply** and opens its saved reply thread.
- A scheduled or quiet opportunity offers **Prepare follow-up**, placing a buyer-specific instruction in the same chat composer without sending it.
- An opportunity without a date offers **Schedule follow-up** and moves focus to its date field. It does not choose a date for you.

When a team workspace is viewed as editor, the card includes only work assigned to that member plus shared reply review. Owners see the whole workspace. Use **Next task** to move through other ready items; your choice stays on that item while you work. If it is removed from the queue, the card returns to the highest-ranked task. Later-only work shows a waiting state instead of inventing an action. Nothing in this card changes a buyer, draft, opportunity or date until you confirm the action in the existing controls.

## Ask in the conversation

In the signed-in pilot, type a clear sales question in the same chat composer. Short English, Traditional Chinese and mixed-language requests use a local intent parser and the saved Today ranking. No model is called, and no new money or provider mode is enabled.

- **Next action:** “What should I do next today?”, “今日最應該跟進邊個？” or “今日下一 best action 係咩？” returns up to three ranked replies, overdue, due-today, quiet or unscheduled items.
- **Replies:** “Who needs a reply?” or “有冇買家覆咗未處理？” shows only buyer replies waiting for review.
- **Due and overdue:** “What is due today?” / “今日有咩到期？” and “Which follow-ups are overdue?” / “邊啲跟進逾期？” separate today from late work.
- **Quiet and undated:** “Which opportunities have gone quiet?” / “邊個買家靜咗好耐？” and “Which opportunities need a date?” / “邊個未有跟進日期？” look for stalled work or active opportunities without a schedule.
- **One buyer:** “What should I do next for Longdan?” or “Longdan 下一步係咩？” shows why that buyer is or is not ready. A scheduled future follow-up is labelled as later rather than due.

Each item shows a reason derived from saved records: buyer reply review, due today, days overdue, days quiet, no follow-up date, or its scheduled date. Select **Choose** on one item to open an inline confirmation. Nothing changes before that confirmation.

- **Review reply** only opens the existing buyer reply review. No buyer request is confirmed there.
- **Prepare follow-up** places the existing instruction in the same chat composer after confirmation. Nothing is drafted, saved or sent automatically.
- **Schedule a date instead** shows a date field and the resolved date. Confirmation updates only that opportunity’s follow-up date. The confirmation buttons also support cancelling, returning to prepare-follow-up, or choosing another date.

The confirmation is checked again before applying: if the work item changed or disappeared, nothing is applied and the card asks you to choose again. Repeated clicks are locked out. A confirmed action shows a receipt in the same card, and opening the card again later recomputes from saved records. **Open Today** remains available for the full queue. The card never sends email or approves a buyer-memory change by itself.

Drafting, sending, scheduling and other action requests stay with their existing workflows. If a buyer name is missing, unmatched or ambiguous, the card asks rather than guessing. Owner suggestions cover the workspace; editor suggestions include their own work plus shared reply review; viewer access receives a read-only message instead. Earlier local answers remain in the chat as plain summaries.

## Buyer brief

In a saved pilot chat with memory enabled, ask “Where are we with Longdan?” or “Longdan 而家點？” The brief reads the current brand’s saved records. It shows active opportunities, confirmed buyer memory and the latest private draft subject. Editors see their assigned opportunities. Sample buyers stay outside the brief.

Ask “Why?”, “仲差咩？” or “之前講過咩？” to see the reason, open questions or recent activity. “What about Hoo Hing?” switches the brief within the conversation. If the name is ambiguous or unknown, enter one full buyer name. Reloading checks the saved buyer identity and version again. The brief excludes draft bodies and unconfirmed memory proposals from the timeline.

A stop request takes priority over other activity. The next checks cover replies awaiting review, overdue or due work, and unscheduled opportunities with at least 14 days of inactivity. The card distinguishes saved drafts, logged outreach and simulated outreach. It makes no conversion forecast. Brief questions run locally without planner requests. They leave sales records unchanged.

## Reviewing a reply

## Next step and call prep

From a buyer brief, ask “What should I ask?” or “下一步點問？” The card shows one suggested action, the recorded reason, and one question taken from that opportunity’s open gaps and the brand playbook. **Put in composer** copies the question. It does not send it. Due or overdue work can open **Today**. A reply waiting for review, or a stop request, does not suggest a buyer question.

Ask “Call prep” or “通話準備” to see the call goal, confirmed records, unknown details, concerns and up to three questions. Questions stay within the current brand and buyer. Nothing is scheduled, drafted or sent until you use the existing confirmation controls.

The reply card shows the buyer and selected opportunities above the original evidence, suggested buyer memory and proposed new opportunities. Confirm each update separately. **Jump to reply options** moves to the private response controls. **More options** lets you review individual signals and change language, tone, length and use of saved preferences. Check the summary before preparing a reply. Saving a private draft requires selecting one opportunity.

From the brief, **Analyze buyer reply** opens the inline form with the current buyer selected. Use **Return to reply review** to continue an existing review in the same conversation. Save manual edits before leaving a reply preview. The brief reads saved drafts only.

## Schedule and complete

## Post-call debrief and follow-up wording

After a call, write `Debrief Longdan: …` or `會後整理 Longdan：…` in the same chat. The local card proposes separate changes for buyer memory, the opportunity note or stage, a follow-up date and a private follow-up draft. Each item can be edited, confirmed or skipped. Only confirmed items are saved. Existing drafts and opportunity history stay intact. A stop request suppresses all follow-up, opportunity and draft proposals. Notes containing instruction-like wording do not trigger automatic changes.

Ask `Should I nudge Longdan?`, `Follow-up wording` or `跟進建議` to see whether a check-in is appropriate. The card copies suggested wording into the composer and never sends it. If the next follow-up date is still in the future, it says to wait until that date. A stop request always blocks wording. Confirmed, edited and skipped debrief items appear as receipts in the card.

## Simple and detailed views

The buyer brief opens in **Simple** view. It shows one suggested next action. Other views are available under **More**. A stop request keeps outreach actions out of the primary position. Use **Detailed** in the header to show every view as a button at once. The choice is remembered per signed-in workspace on this browser. The same chats, confirmations, evidence and saved records remain available in both views.

## Updating a saved proposal brief

Open a saved proposal brief again after adding a confirmed buyer preference, opportunity update or approved brand reference. The card lists what changed since that saved version. **Update and save** opens an editable copy; saving creates a new version and keeps earlier versions intact. New confirmed scope is appended to your edited wording. Previously saved fields are never overwritten.

Today lists saved proposal briefs that need follow-up. A saved brief with no follow-up date offers to open the brief for scheduling. A waiting brief shows the scheduled date and offers no chase. Once the date is due or overdue, Today offers grounded follow-up wording for the composer. Stop requests hide the reminder.

When a buyer asks for proof, pricing, delivery, availability, guarantees or case examples, the reply card includes **Proof / objection basis**. It quotes only approved brand claims or approved knowledge in the matching language. If no approved basis exists, it tells the seller not to confirm it and suggests a question to ask.

1. Choose a date and select **Schedule**. The schedule belongs to that opportunity's current update.
2. Select **Tomorrow** to move an open follow-up one day later.
3. Select **Log outreach** after contacting the buyer outside BuyerOS.
4. Record the channel, outcome and next follow-up. BuyerOS adds the chosen number of working days, skipping Saturday and Sunday.
5. Select **Complete** for a follow-up that happened without a recorded outreach outcome.
6. Select **Prepare in chat** to reopen a saved conversation for that opportunity. If none exists, BuyerOS places the follow-up instruction in the composer without sending it.

Each decision is retained as a private, append-only record. Scheduling and completion do not alter the opportunity, buyer memory or email drafts. Undo from the confirmation message restores the previous follow-up list.

## Outcomes and conversion

The cockpit records email, WhatsApp and call outreach with these outcomes:

- Sent, with no reply yet
- No response
- Replied
- Sample requested
- Quotation requested
- Won
- Lost

The latest recorded outcome appears on the opportunity card. The conversion summary shows attempted opportunities, responded opportunities, reply rate, sample requests, quotation requests and wins. Wins and losses close the cockpit task without scheduling another outreach.

The buyer's latest channel, outcome and follow-up date remain visible when the operator prepares the next message, so the model and seller have a current next step to work from.

## Safety

- A new opportunity update starts without the old update's schedule.
- Revoked or changed buyers and their follow-up records are hidden.
- Invalid dates and records that reference an unknown opportunity event are rejected.
- Scheduling, snoozing, outreach logging and completion do not call a model or send an email.
- Live drafting continues to use the existing Go trial controls.
