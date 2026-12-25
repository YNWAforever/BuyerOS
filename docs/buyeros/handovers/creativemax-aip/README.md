# BuyerOS × CreativeMax AIP handover

**Start with [Codex_Kickoff.md](Codex_Kickoff.md).** It scopes an independent, offline integration task alongside stabilization. This folder contains planning documents and a local simulation. It adds no feature to the running application.

| File | Use |
|---|---|
| [Integration plan](BuyerOS_AIP_Integration_Plan.md) | Architecture, agent priorities, business case and release gates |
| [Specialist brief](Specialist_Brief.md) | Proposed tool mapping and synthetic input/output |
| [Seller playbook](Seller_Playbook_zhHK_EN.md) | English and Hong Kong Chinese walkthrough |
| [Pilot scorecard](Pilot_Scorecard.csv) | Two independent reviewers, 20 cases |
| [Rehearsal instructions](START_HERE.md) | How to run [demo.py](demo.py) and [test_demo.py](test_demo.py) |
| [BuyerOS_AIP_Codex_Kit.zip](BuyerOS_AIP_Codex_Kit.zip) | Portable copy of the eight handover files |

From this directory, run the standalone rehearsal with Python 3.10 or later.

```sh
python -B demo.py
python -B -m unittest -v
```

Expected result — 13 reference tests. They validate synthetic cases only. Keep the free drafting path available and production access disabled.

This public edition omits private source links, workflow identifiers and internal deployment details. The original review used BuyerOS commit [efdbc61e](https://github.com/YNWAforever/BuyerOS/commit/efdbc61e0214b7dad8e07a93e60e9c3fcdd63ae9). Recheck the current implementation before integrating shared files.
