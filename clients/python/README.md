# Release Gate Python client

Stdlib-only Python client/CLI for Release Gate. Evaluate locally from eval JSON, or call a running Release Gate API for authoritative server recompute/save/report.

```bash
pip install -e clients/python
release-gate check examples/eval-pass.json
release-gate check examples/eval-blocked.json  # exit 1
release-gate evaluate examples/eval-pass.json --api-url http://localhost:8787
release-gate report examples/eval-pass.json --api-url http://localhost:8787
```

```python
from release_gate import evaluate_local, ReleaseGateClient
result = evaluate_local(eval_payload)
client = ReleaseGateClient("http://localhost:8787")
saved = client.save(eval_payload)
report = client.report(eval_payload)
```
