# BuyerOS × FIMMICK AIP · Offline starter

Open **BuyerOS_AIP_Integration_Plan.md** for the decision, evidence and delivery plan. **Seller_Playbook_zhHK_EN.md** is a bilingual rehearsal for a seller and a campaign owner. **Specialist_Brief.md** describes the required business behavior for FIMMICK AIP. **Codex_Kickoff.md** is the engineering prompt for an independent offline worktree.

## Run locally

Use Python 3.10 or later from this extracted folder. No packages, credentials, internet, server or database are required.

```text
python -B demo.py
python -B -m unittest -v
```

Expected result — a synthetic preview, one simulated decision and one unsaved edit. All 13 contract tests should pass. No configuration in this folder enables a real provider.

**Deliberate limits.** The Python rehearsal permits two fixed English statements and two known angles. It demonstrates the shape of tool arguments and an imagined parsed result. The bilingual prose is for human review. The program does not implement authorization, protocol negotiation, persistent deduplication, a general factual checker, an actual network client, a trained model or a payable transaction. The illustrated price lock and receipt are prerequisites for a future pilot. The current CreativeMax result handler alone cannot supply them.

## Evaluate a future trial

Use **Pilot_Scorecard.csv** privately after a trial is authorized. There are two review rows per case. The pilot owner prepares matched versions, privately randomizes which is shown first per reviewer and hides the version source. Each seller records times and preference before the owner decodes the labels. Alternate which version comes first to reduce ordering effects. Enter no personal data, company names or draft content.

- The owner records AIP charges once per account in reviewer 1's row, including paid failures. An unknown charge stays blank with receipt status unresolved. Confirmed zero costs use 0.
- Use local or AIP for the decoded preference. Two AIP votes count as an account win. A disagreement or missing review cannot count as a win. Record whether a draft was accepted once per account in reviewer 1’s row.
- Calculate time reduction as 1 minus the median AIP seconds divided by the median local seconds, using completed pairs. Report incomplete cases separately. Credits per accepted draft equal all reconciled AIP charges divided by the number of distinct accounts with an accepted AIP draft. Report undefined if none qualify.
- Count major edits and any unsupported claim in accepted text. Stop for unauthorized transfers, over-cap charges, or unexplained debits. Approval for sending remains separate from evaluation.

This kit contains no workflow exports, provider settings, credentials or real account examples.

