import json
import unittest
from dataclasses import replace
from demo import (Approval, Blocked, BUYER, KEY, OFFER, Rehearsal, Snapshot, TOKEN,
                  preview, sample_result)


class ContractTest(unittest.TestCase):
    def setUp(self):
        self.s = Snapshot()
        self.run1 = Rehearsal(Approval(self.s))

    def test_minimal_projection(self):
        args = preview(self.s)
        self.assertEqual(set(args), {"tool_slug", "form_data"})
        self.assertEqual(set(args["form_data"]), {"brief_json"})
        self.assertEqual(json.loads(args["form_data"]["brief_json"]), {
            "buyer": {"ref": "E1", "text": BUYER}, "offer": {"ref": "F1", "text": OFFER},
            "allowed_angles": ["permission", "route"], "locale": "en"})

    def test_unauthorized_sources(self):
        for edit in (dict(approved_offer=False), dict(durable_support=False),
                     dict(evidence=""), dict(fact="Promise 60% growth"),
                     dict(evidence=BUYER + " name@example.invalid")):
            with self.assertRaises(Blocked):
                preview(replace(self.s, **edit))

    def test_funding_scope_or_grant_unknown(self):
        for edit in (dict(payer=""), dict(release_grant=""), dict(mapping="v2")):
            s = replace(self.s, **edit)
            with self.assertRaises(Blocked):
                Rehearsal(Approval(s)).submit(s)

    def test_price_and_account_limits(self):
        for args in (dict(tariff=1), dict(tariff=3), dict(price_lock=False), dict(tariff=None),
                     dict(balance=1), dict(remaining=1), dict(enabled=False)):
            with self.assertRaises(Blocked):
                self.run1.submit(self.s, **args)
        self.assertEqual((self.run1.calls, self.run1.held), (0, 0))

    def test_explicit_approval_and_max(self):
        for edit in (dict(approved=False), dict(max_credits=1)):
            with self.assertRaises(Blocked):
                Rehearsal(Approval(self.s, **edit)).submit(self.s)

    def test_unknown_submission_never_repeats(self):
        self.run1.submit(self.s, ack=None)
        self.assertEqual(self.run1.state, "reconcile")
        with self.assertRaises(Blocked):
            self.run1.submit(self.s)
        self.assertEqual((self.run1.calls, self.run1.held), (1, 2))

    def test_wrong_history(self):
        self.run1.submit(self.s)
        with self.assertRaises(Blocked):
            self.run1.poll(dict(sample_result(), history_token="different"))
        self.assertEqual(self.run1.state, "reconcile")

    def test_bound_poll(self):
        self.run1.submit(self.s)
        msg = dict(status="pending", history_token=TOKEN)
        self.assertEqual([self.run1.poll(msg) for _ in range(3)],
                         ["pending", "pending", "reconcile"])
        self.assertEqual(self.run1.calls, 1)

    def test_failure_is_not_refund(self):
        self.run1.submit(self.s)
        self.run1.poll(dict(status="failed", history_token=TOKEN))
        with self.assertRaises(Blocked):
            self.run1.settle(TOKEN, 0)
        self.assertEqual(self.run1.held, 2)
        self.run1.settle(TOKEN, 0, confirmed=True)
        self.assertEqual(self.run1.held, 0)

    def test_quarantine_result(self):
        for result in ({"wrong": {}}, {KEY: {"angle": "route", "refs": ["E1"]}},
                       {KEY: {"angle": "route", "refs": ["E1", "F1"], "send": True}},
                       {KEY: {"angle": "invented revenue", "refs": ["E1", "F1"]}}):
            run = Rehearsal(Approval(self.s))
            run.submit(self.s)
            with self.assertRaises(Blocked):
                run.poll(dict(sample_result(), result=result))
            self.assertEqual(run.state, "quarantined")
            with self.assertRaises(Blocked):
                run.apply(self.s, confirm=True)

    def test_revalidate_on_return(self):
        self.run1.submit(self.s)
        self.run1.poll(sample_result())
        for field in ("actor", "workspace", "project", "revision", "fact_version",
                      "draft", "evidence_version", "release_grant", "payer", "mapping"):
            with self.assertRaises(Blocked):
                self.run1.apply(replace(self.s, **{field: 99}), confirm=True)

    def test_edit_conflict_or_reply(self):
        self.run1.submit(self.s)
        self.run1.poll(sample_result())
        for args in ({}, dict(confirm=True, dirty=True), dict(confirm=True, replied=True)):
            with self.assertRaises(Blocked):
                self.run1.apply(self.s, **args)

    def test_review_only(self):
        self.run1.submit(self.s)
        self.run1.poll(sample_result())
        with self.assertRaises(Blocked):
            self.run1.poll(sample_result())
        self.assertEqual(self.run1.held, 2)
        self.run1.settle(TOKEN, 2, confirmed=True)
        edit = self.run1.apply(self.s, confirm=True)
        self.assertEqual(set(edit), {"subject", "body", "dirty", "approved"})
        self.assertTrue(edit["dirty"])
        self.assertFalse(edit["approved"])
        with self.assertRaises(Blocked):
            self.run1.apply(self.s, confirm=True)


if __name__ == "__main__":
    unittest.main()

