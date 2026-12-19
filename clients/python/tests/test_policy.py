import copy
import unittest
from pathlib import Path

from release_gate import (
    build_receipt,
    evaluate_local,
    load_evaluation,
    load_policy,
    pr_comment_markdown,
    receipt_markdown,
    webhook_payload,
)
from release_gate.cli import main
from release_gate.policy import parse_yaml_subset, sha256_hex

ROOT = Path(__file__).resolve().parents[3]


class PolicyTests(unittest.TestCase):
    def setUp(self):
        self.policy = load_policy(ROOT / "examples/policy.yaml")
        self.payload = load_evaluation(ROOT / "examples/eval-policy-demo.json")

    def test_yaml_and_json_policy_match(self):
        self.assertEqual(self.policy, load_policy(ROOT / "examples/policy.json"))

    def test_yaml_subset_lists(self):
        parsed = parse_yaml_subset("a:\n  - name: x\n    v: 1\n  - name: y\n    v: 2\nb: [1, two]\n")
        self.assertEqual(parsed["a"][1], {"name": "y", "v": 2})
        self.assertEqual(parsed["b"], [1, "two"])

    def test_policy_demo_passes(self):
        result = evaluate_local(self.payload, self.policy)
        self.assertEqual(result["verdict"], "PASS")
        ids = {c["id"] for c in result["checks"]}
        self.assertTrue({"slo-p95", "slice:noisy", "evidence:artifactHash", "approvals"} <= ids)

    def test_slo_floor_blocks_even_when_relative_checks_pass(self):
        payload = copy.deepcopy(self.payload)
        payload["candidate"]["p95Ms"] = 900  # still faster than baseline, above SLO 800
        result = evaluate_local(payload, self.policy)
        self.assertEqual(result["verdict"], "BLOCKED")
        self.assertEqual(next(c for c in result["checks"] if c["id"] == "slo-p95")["status"], "fail")

    def test_slice_regression_blocks(self):
        payload = copy.deepcopy(self.payload)
        payload["slices"][1]["quality"] = 15.5  # accented slice WER regresses >5%
        result = evaluate_local(payload, self.policy)
        self.assertEqual(result["verdict"], "BLOCKED")

    def test_missing_required_evidence_is_incomplete(self):
        payload = copy.deepcopy(self.payload)
        del payload["candidate"]["artifactHash"]
        result = evaluate_local(payload, self.policy)
        self.assertEqual(result["verdict"], "INCOMPLETE")

    def test_rejected_approver_blocks_and_pending_is_incomplete(self):
        payload = copy.deepcopy(self.payload)
        payload["approvers"][0]["decision"] = "rejected"
        self.assertEqual(evaluate_local(payload, self.policy)["verdict"], "BLOCKED")
        payload["approvers"][0]["decision"] = "pending"
        self.assertEqual(evaluate_local(payload, self.policy)["verdict"], "INCOMPLETE")

    def test_bad_artifact_hash_is_invalid(self):
        payload = copy.deepcopy(self.payload)
        payload["candidate"]["artifactHash"] = "not-a-hash"
        result = evaluate_local(payload, self.policy)
        self.assertEqual(result["verdict"], "INCOMPLETE")
        self.assertTrue(any("artifactHash" in e for e in result["errors"]))

    def test_statistical_confidence_opt_in_warns_on_noise(self):
        policy = {**self.policy, "requireStatisticalConfidence": True}
        result = evaluate_local(self.payload, policy)
        check = next(c for c in result["checks"] if c["id"] == "statistical-confidence")
        self.assertEqual(check["status"], "warn")  # 0.3pp delta at n=2400 is within noise

    def test_receipt_is_deterministic_and_hash_bound(self):
        result = evaluate_local(self.payload, self.policy)
        merged = {**self.payload, "policy": self.policy}
        r1 = build_receipt(merged, result, generated_at="2026-12-18T00:00:00Z")
        r2 = build_receipt(merged, result, generated_at="2026-12-18T00:00:00Z")
        self.assertEqual(r1, r2)
        body = {k: v for k, v in r1.items() if k != "receiptHash"}
        self.assertEqual(r1["receiptHash"], "sha256:" + sha256_hex(body))
        self.assertIn("not a cryptographic signature", receipt_markdown(r1))

    def test_pr_comment_and_webhook(self):
        result = evaluate_local(self.payload, self.policy)
        comment = pr_comment_markdown(self.payload, result)
        self.assertIn("Release Gate: PASS", comment)
        self.assertIn("| Slice noisy | PASS |", comment)
        hook = webhook_payload(self.payload, result)
        self.assertTrue(hook["dryRun"])
        self.assertEqual(hook["verdict"], "PASS")

    def test_cli_policy_and_receipt_exit_codes(self):
        self.assertEqual(main(["check", str(ROOT / "examples/eval-policy-demo.json"),
                               "--policy", str(ROOT / "examples/policy.yaml")]), 0)
        self.assertEqual(main(["receipt", str(ROOT / "examples/eval-policy-demo.json"),
                               "--policy", str(ROOT / "examples/policy.json"),
                               "--generated-at", "2026-12-18T00:00:00Z"]), 0)
        self.assertEqual(main(["pr-comment", str(ROOT / "examples/eval-blocked.json")]), 1)


if __name__ == "__main__":
    unittest.main()
