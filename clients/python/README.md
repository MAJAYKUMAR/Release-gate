# Release Gate Python client

Stdlib-only Python client/CLI for Release Gate. Evaluate locally from eval JSON, or call a running Release Gate API for authoritative server recompute/save/report. Includes policy-as-code (YAML subset or JSON), absolute SLO floors, slice guardrails, required-evidence/approver checks, hash-bound audit receipts, PR-comment Markdown, and webhook payload dry-runs.

```bash
pip install -e clients/python
release-gate check examples/eval-pass.json
release-gate check examples/eval-blocked.json  # exit 1
release-gate check examples/eval-policy-demo.json --policy examples/policy.yaml
release-gate receipt examples/eval-policy-demo.json --policy examples/policy.yaml --format md
release-gate pr-comment examples/eval-policy-demo.json --policy examples/policy.json
release-gate webhook examples/eval-policy-demo.json --policy examples/policy.json  # dry-run only
release-gate evaluate examples/eval-pass.json --api-url http://localhost:8787
release-gate report examples/eval-pass.json --api-url http://localhost:8787
```

```python
from release_gate import evaluate_local, load_policy, build_receipt, ReleaseGateClient
policy = load_policy("examples/policy.yaml")
result = evaluate_local(eval_payload, policy)   # local preview with policy
receipt = build_receipt({**eval_payload, "policy": policy}, result)
client = ReleaseGateClient("http://localhost:8787")
saved = client.save(eval_payload)      # server recomputes verdict
report = client.report(eval_payload)   # Markdown report
```

Receipts are hash-bound (tamper-evident), not cryptographically signed.
