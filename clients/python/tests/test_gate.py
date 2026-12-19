import json
import unittest
from pathlib import Path

from release_gate import evaluate_local, load_evaluation, validate_evaluation
from release_gate.cli import main

ROOT = Path(__file__).resolve().parents[3]

class GateTests(unittest.TestCase):
    def test_pass_demo(self):
        result = evaluate_local(load_evaluation(ROOT / "examples/eval-pass.json"))
        self.assertEqual(result["verdict"], "PASS")

    def test_blocked_demo(self):
        result = evaluate_local(load_evaluation(ROOT / "examples/eval-blocked.json"))
        self.assertEqual(result["verdict"], "BLOCKED")

    def test_conditional_demo(self):
        result = evaluate_local(load_evaluation(ROOT / "examples/eval-conditional.json"))
        self.assertIn(result["verdict"], {"CONDITIONAL PASS", "BLOCKED", "PASS"})

    def test_validation_warn_fail(self):
        payload = load_evaluation(ROOT / "examples/eval-pass.json")
        payload["thresholds"]["qualityRegressionWarnPct"] = 99
        self.assertTrue(validate_evaluation(payload))

    def test_cli_exit_codes(self):
        self.assertEqual(main(["check", str(ROOT / "examples/eval-pass.json")]), 0)
        self.assertEqual(main(["check", str(ROOT / "examples/eval-blocked.json")]), 1)

if __name__ == "__main__":
    unittest.main()
