# Release Gate — Model Migration & Release Readiness

**Should this model ship?** Release Gate compares a baseline model against a
candidate — quality, latency, throughput, cost, error rate, eval sample size —
plus rollback / observability / security readiness checklists, and returns a
verdict that is **recomputed on the server**, never trusted from the client:

`PASS` · `CONDITIONAL PASS` · `BLOCKED` · `INCOMPLETE`

Built by **Ajay Kumar**, AI/ML Engineer | MLOps & ML Platform Lead ·
[Portfolio](https://ajay-kumar-ml.vercel.app/) · [GitHub](https://github.com/MAJAYKUMAR)

> All bundled scenarios are **demo data** — illustrative numbers invented for
> this repository, labeled `demo` / `demo-derived` everywhere they appear.
> No customer data, no employer-internal metrics, no invented savings.

## The problem

Model migrations (a faster runtime, a new checkpoint, a serving upgrade)
usually get decided on one number — quality on an eval set, or a latency
screenshot. The failures that hurt in production are the other axes: p99
regressions, cost-per-1k creep, error-rate drift, an eval set too small to
mean anything, and the classics — no rollback flag, no alerts, secrets in
the image. Release Gate puts all of them behind one explicit, thresholded,
auditable gate that can also run in CI and fail the build.

## Features

- **Baseline vs candidate**: direction-aware quality (higher- or lower-is-better,
  e.g. accuracy vs WER), p50/p95/p99 latency, throughput, GPU/instance,
  cost per 1k requests, error rate, eval sample size.
- **Editable thresholds** with validated ranges and `warn < fail` ordering,
  enforced in the browser *and* on the server.
- **Rollback / observability / security checklists** — critical items block
  the release; non-critical failures warn.
- **Server-side verdict recompute** with readiness score (0–100), risk
  summary, and a 30/60/90 plan generated from failed/warned checks.
- **Incomplete-save guard**: missing evidence cannot be saved as final
  (explicit drafts stay visibly `INCOMPLETE`).
- **Demo provenance**: editing a demo scenario keeps the `demo-derived`
  label until reset/new — the server refuses to launder it to `user`.
- **Eval JSON import** (paste or file, UI + API) and a **CLI/CI gate**
  that exits nonzero on `BLOCKED`/`INCOMPLETE`.
- **Save / list / load / delete** evaluations via API; Markdown report
  export + print view including thresholds, checklist, and timestamps.
- Dark control-plane UI, responsive (no horizontal overflow on mobile),
  meta/OG tags, favicon.
- **Policy-as-code** (`examples/policy.yaml` / `policy.json`): org-level
  thresholds, **absolute SLO floors** (max p95/p99, error rate, cost/1k;
  min quality/throughput/sample size — breaching one blocks even when the
  candidate beats the baseline), **slice/subgroup guardrails**,
  **required evidence**, and **approver sign-off** requirements.
- **Artifact binding**: model/dataset/config versions + `sha256:` artifact
  hash on the evaluation, validated and carried into reports/receipts.
- **Hash-bound audit receipt** (Python CLI): deterministic JSON/Markdown
  binding input hash → verdict → checks → approvers. It is tamper-evident,
  **not** a cryptographic signature, and says so.
- **PR-comment Markdown + webhook payload dry-run** generators (Python CLI)
  for CI status comments and Slack/webhook notifications.
- **Statistical-confidence check** (opt-in policy flag): warns when the
  quality delta is within the 95% normal-approx. margin at the eval n.

## Feature matrix

| Capability | Web UI | API/server | Node CLI | Python client/CLI |
|---|:---:|:---:|:---:|:---:|
| Baseline (champion) vs candidate (challenger) verdict | ✓ | ✓ recomputed | ✓ | ✓ local + API |
| Relative thresholds + readiness checklists | ✓ | ✓ | ✓ | ✓ |
| Policy-as-code (thresholds/SLO/slices/evidence/approvers) | — | ✓ via eval JSON | ✓ `--policy` JSON | ✓ `--policy` YAML/JSON |
| Absolute SLO floors + slice guardrails | — | ✓ | ✓ | ✓ |
| Artifact binding (versions + sha256 hash) | — | ✓ report | ✓ | ✓ receipt |
| Hash-bound audit receipt (JSON/Markdown) | — | — | — | ✓ `receipt` |
| PR-comment Markdown / webhook dry-run | — | — | — | ✓ `pr-comment` / `webhook` |
| Save/list/load/delete + Markdown report | ✓ | ✓ | — | ✓ via API |
| Docker / Helm / CI gate exit codes | — | ✓ | ✓ | ✓ |

Demo scenarios: Whisper → faster-whisper (**PASS**), Qwen serving upgrade
(**CONDITIONAL PASS**), classification model swap (**BLOCKED**) — all demo data.

## Quickstart

```bash
npm install
npm run dev          # client http://localhost:5173 · API http://localhost:8787
npm test             # gate logic, validation, API (vitest)
npm run typecheck
npm run lint         # prettier check
npm run build        # client -> dist-client, server -> dist-server
npm start            # production server on $PORT (default 8787)
```

Docker / Kubernetes:

```bash
docker compose up --build        # http://localhost:8787
helm install release-gate ./charts/release-gate --set image.repository=<your-image>
```

## Architecture

```mermaid
flowchart LR
  UI["React + Vite client<br/>(dark control-plane UI)"] -->|"POST /api/evaluate (debounced)"| API
  CLI["scripts/gate-check.mjs<br/>(CI gate, exit≠0 on BLOCKED)"] -->|"compiled shared logic<br/>or GATE_API_URL"| GATE
  subgraph Server["Node + Express API"]
    API["REST endpoints"] --> GATE["src/shared/gate.ts<br/>validation + verdict + report"]
    API --> STORE["JSON file store<br/>(demo-grade, see below)"]
  end
  UI -.->|"same gate.ts, local preview only"| GATE
```

One shared TypeScript module (`src/shared/gate.ts`) implements validation,
thresholds, checklists, verdict, readiness score, risk summary, 30/60/90
plan, and the Markdown report. The client uses it for instant preview; the
server recomputes authoritatively on every evaluate/save/import — a forged
client `verdict: "PASS"` is ignored (covered by tests).

**Persistence note:** saved evaluations live in a JSON file store
(`DATA_FILE`, or `:memory:` for ephemeral demo mode). This is a deliberate
trade-off: no native dependencies (e.g. `better-sqlite3`), so `npm install`
is reliable anywhere. It is single-writer and demo-grade; for real
multi-user deployment, swap `Store` in `server/app.ts` for Postgres/SQLite
behind the same API.

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness |
| GET | `/api/demos` | Labeled demo scenarios |
| POST | `/api/evaluate` | Validate + server-recompute verdict (no save) |
| POST | `/api/import` | Validate + recompute an imported eval JSON (no save) |
| GET | `/api/evaluations` | List saved evaluations (each with recomputed result) |
| POST | `/api/evaluations` | Save (`{"draft": true}` allows INCOMPLETE) |
| GET / PUT / DELETE | `/api/evaluations/:id` | Load / update / delete |
| GET | `/api/evaluations/:id/report.md` | Markdown report |
| POST | `/api/report` | Markdown report for an unsaved evaluation |

Invalid payloads return `422` with human-readable `errors`.

## Eval JSON format

```jsonc
{
  "title": "Whisper → faster-whisper migration",
  "qualityMetric": "WER %",
  "direction": "lower",              // "higher" | "lower" is better
  "baseline":  { "name": "Whisper", "quality": 12.4, "p50Ms": 820, "p95Ms": 1450,
                 "p99Ms": 2100, "throughputRps": 6.5, "instance": "1× A10G",
                 "costPer1kUsd": 1.92, "errorRatePct": 0.4, "sampleSize": 2400 },
  "candidate": { "name": "faster-whisper", "quality": 12.1, "p50Ms": 310, "p95Ms": 560,
                 "p99Ms": 840, "throughputRps": 17.8, "instance": "1× A10G",
                 "costPer1kUsd": 0.71, "errorRatePct": 0.35, "sampleSize": 2400 },
  "thresholds": { "qualityRegressionWarnPct": 1, "qualityRegressionFailPct": 3,
                  "latencyP95IncreaseWarnPct": 10, "latencyP95IncreaseFailPct": 25,
                  "costIncreaseWarnPct": 10, "costIncreaseFailPct": 30,
                  "errorRateIncreaseWarnPp": 0.1, "errorRateIncreaseFailPp": 0.5,
                  "throughputDropWarnPct": 10, "throughputDropFailPct": 25,
                  "minSampleSize": 500 },
  "checklist": { "rb-flag": "pass", "ob-alerts": "pass" /* … pass|fail|na|unanswered */ },
  "provenance": "user"               // demo | demo-derived | user | imported
}
```

Runnable examples: [`examples/eval-pass.json`](examples/eval-pass.json),
[`examples/eval-conditional.json`](examples/eval-conditional.json),
[`examples/eval-blocked.json`](examples/eval-blocked.json),
[`examples/eval-policy-demo.json`](examples/eval-policy-demo.json) with
[`examples/policy.yaml`](examples/policy.yaml) /
[`examples/policy.json`](examples/policy.json) (all demo data). Eval JSON may
also carry `slices`, `approvers`, `datasetVersion`, `configVersion`,
per-side `modelVersion`/`artifactHash`, and an embedded `policy` object.

## CLI / CI gate

```bash
npm run build
node scripts/gate-check.mjs examples/eval-pass.json     # exit 0
node scripts/gate-check.mjs examples/eval-blocked.json  # exit 1 — build fails
# or against a running server:
GATE_API_URL=http://localhost:8787 node scripts/gate-check.mjs eval.json
# stricter: CONDITIONAL PASS also fails
node scripts/gate-check.mjs eval.json --allow-conditional=false
```

In GitHub Actions, generate the eval JSON from your eval harness and run
the gate as a required step — see `docs/github-actions/ci.yml` (copy to `.github/workflows/ci.yml` to enable), where this
repo gates itself (PASS demo must exit 0, BLOCKED demo must exit 1).


## Python client / CLI

ML pipelines are Python-first, so Release Gate ships a stdlib-only Python
client in [`clients/python`](clients/python): local eval-JSON checks,
HTTP evaluate/save/report against a running server, and a `release-gate`
CLI for CI.

```bash
pip install -e clients/python
release-gate check examples/eval-pass.json
release-gate check examples/eval-blocked.json  # exit 1
release-gate evaluate examples/eval-pass.json --api-url http://localhost:8787
# policy-as-code + receipt + PR comment + webhook dry-run:
release-gate check examples/eval-policy-demo.json --policy examples/policy.yaml
release-gate receipt examples/eval-policy-demo.json --policy examples/policy.yaml --format md
release-gate pr-comment examples/eval-policy-demo.json --policy examples/policy.json
release-gate webhook examples/eval-policy-demo.json --policy examples/policy.json  # dry-run, sends nothing
PYTHONPATH=clients/python python3 -m unittest discover -s clients/python/tests -v
```

```python
from release_gate import evaluate_local, ReleaseGateClient
result = evaluate_local(eval_payload)  # local preview
client = ReleaseGateClient("http://localhost:8787")
saved = client.save(eval_payload)      # server recomputes verdict
report = client.report(eval_payload)   # Markdown report
```

## Deployment & operations

- **Docker**: multi-stage build, non-root runtime, healthcheck
  (`Dockerfile`, `docker-compose.yml`).
- **Kubernetes**: Helm chart in `charts/release-gate` (non-root,
  dropped capabilities, readiness/liveness probes, optional PVC).
- **CI**: typecheck + lint + tests + build + Docker build; Trivy image
  scan (non-blocking/report-only); CodeQL template in `docs/github-actions/codeql.yml`; Dependabot (npm, Actions, Docker). Workflow templates live under `docs/github-actions/` because the publishing GitHub App lacks workflows permission; copy them to `.github/workflows/` to enable CI/CodeQL.
- **Config**: `.env.example` (`PORT`, `DATA_FILE`, `CORS_ORIGINS`).

## Security & privacy

- No auth is built in — run it behind your own auth/reverse proxy, or
  locally. Do not expose the demo store to the public internet as-is.
- The server validates every payload (types, ranges, `warn < fail`,
  latency ordering, unknown checklist items) and caps JSON body size.
- CORS is same-origin by default; allowlist via `CORS_ORIGINS`.
- Evaluations should contain aggregate metrics only — never raw PII,
  prompts, or secrets. Demo data is labeled; nothing here phones home.

## Roadmap

- Auth + workspaces, Postgres/SQLite store for multi-user deployment
- MLflow / Prometheus / eval-harness adapters (emit eval JSON from CI jobs)
- Live Slack/webhook send + GitHub PR status/comment posting from CI
  (today: payload/comment generators, dry-run only)
- Canary controller integration (staged traffic + automatic rollback on
  drift/error triggers; today: rollback checklist + policy triggers)
- Bootstrap/permutation statistical tests and drift detection
  (today: opt-in normal-approx. confidence check)
- Cryptographic receipt signing (e.g. Sigstore/cosign) on top of the
  hash-bound receipt; artifact-provenance attestation (SLSA-style)

## Production ML Platform Audit

This gate is the same discipline I apply in a fractional
**Production ML Platform Audit**: quality/latency/cost evidence, rollback
and observability readiness, and a written ship / don't-ship verdict with a
30/60/90 remediation plan. If your team is migrating models without that
gate, start at [ajay-kumar-ml.vercel.app](https://ajay-kumar-ml.vercel.app/)
or [github.com/MAJAYKUMAR](https://github.com/MAJAYKUMAR).

## License

[MIT](LICENSE) © Ajay Kumar. Contributions welcome — see
[CONTRIBUTING.md](CONTRIBUTING.md).
