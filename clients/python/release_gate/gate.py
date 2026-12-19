"""Local Release Gate evaluation logic (stdlib only).

Mirrors the TypeScript gate's core thresholds/checklist for Python ML
pipelines. For authoritative verdicts, use ReleaseGateClient against a
running server, which recomputes server-side.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

DEFAULT_THRESHOLDS = {
    "qualityRegressionWarnPct": 1, "qualityRegressionFailPct": 3,
    "latencyP95IncreaseWarnPct": 10, "latencyP95IncreaseFailPct": 25,
    "costIncreaseWarnPct": 10, "costIncreaseFailPct": 30,
    "errorRateIncreaseWarnPp": 0.1, "errorRateIncreaseFailPp": 0.5,
    "throughputDropWarnPct": 10, "throughputDropFailPct": 25,
    "minSampleSize": 500,
}
CRITICAL_CHECKLIST = {"rb-flag", "rb-artifact", "rb-data", "ob-alerts", "ob-logs", "se-secrets", "se-deps", "se-access"}
CHECKLIST_IDS = CRITICAL_CHECKLIST | {"rb-trigger", "ob-dash", "ob-canary", "se-input"}
NUMERIC_FIELDS = ["quality", "p50Ms", "p95Ms", "p99Ms", "throughputRps", "costPer1kUsd", "errorRatePct", "sampleSize"]

def load_evaluation(path: str | Path) -> dict[str, Any]:
    return json.loads(Path(path).read_text(encoding="utf-8"))

def validate_evaluation(payload: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if not isinstance(payload, dict):
        return ["evaluation must be a JSON object"]
    for key in ["title", "qualityMetric", "direction", "baseline", "candidate"]:
        if key not in payload:
            errors.append(f"missing {key}")
    if payload.get("direction") not in ("higher", "lower"):
        errors.append("direction must be 'higher' or 'lower'")
    thresholds = {**DEFAULT_THRESHOLDS, **(payload.get("thresholds") or {})}
    for warn, fail in [
        ("qualityRegressionWarnPct", "qualityRegressionFailPct"),
        ("latencyP95IncreaseWarnPct", "latencyP95IncreaseFailPct"),
        ("costIncreaseWarnPct", "costIncreaseFailPct"),
        ("errorRateIncreaseWarnPp", "errorRateIncreaseFailPp"),
        ("throughputDropWarnPct", "throughputDropFailPct"),
    ]:
        if thresholds[warn] > thresholds[fail]:
            errors.append(f"{warn} must be <= {fail}")
    for side in ["baseline", "candidate"]:
        data = payload.get(side) or {}
        for field in NUMERIC_FIELDS:
            value = data.get(field)
            if value is not None and (not isinstance(value, (int, float)) or value < 0):
                errors.append(f"{side}.{field} must be a non-negative number or null")
        if data.get("errorRatePct") is not None and data["errorRatePct"] > 100:
            errors.append(f"{side}.errorRatePct must be <= 100")
    for item_id, answer in (payload.get("checklist") or {}).items():
        if item_id not in CHECKLIST_IDS:
            errors.append(f"unknown checklist item {item_id}")
        if answer not in ("pass", "fail", "na", "unanswered"):
            errors.append(f"checklist {item_id} must be pass|fail|na|unanswered")
    return errors

def _pct_change(baseline: float | None, candidate: float | None) -> float | None:
    if baseline is None or candidate is None or baseline == 0:
        return None
    return (candidate - baseline) / baseline * 100

def _status(value: float | None, warn: float, fail: float) -> str:
    if value is None:
        return "incomplete"
    if value > fail:
        return "fail"
    if value > warn:
        return "warn"
    return "pass"

def evaluate_local(payload: dict[str, Any]) -> dict[str, Any]:
    errors = validate_evaluation(payload)
    if errors:
        return {"verdict": "INCOMPLETE", "readinessScore": 0, "checks": [], "errors": errors}
    thresholds = {**DEFAULT_THRESHOLDS, **(payload.get("thresholds") or {})}
    baseline, candidate = payload["baseline"], payload["candidate"]
    checks: list[dict[str, str]] = []

    quality_change = _pct_change(baseline.get("quality"), candidate.get("quality"))
    regression = None if quality_change is None else (quality_change if payload["direction"] == "lower" else -quality_change)
    checks.append({"id": "quality", "label": "Quality regression", "status": _status(regression, thresholds["qualityRegressionWarnPct"], thresholds["qualityRegressionFailPct"]), "detail": f"regression {regression:.2f}%" if regression is not None else "missing quality"})
    latency = _pct_change(baseline.get("p95Ms"), candidate.get("p95Ms"))
    checks.append({"id": "latency-p95", "label": "p95 latency increase", "status": _status(latency, thresholds["latencyP95IncreaseWarnPct"], thresholds["latencyP95IncreaseFailPct"]), "detail": f"change {latency:.2f}%" if latency is not None else "missing p95Ms"})
    cost = _pct_change(baseline.get("costPer1kUsd"), candidate.get("costPer1kUsd"))
    checks.append({"id": "cost", "label": "Cost per 1k increase", "status": _status(cost, thresholds["costIncreaseWarnPct"], thresholds["costIncreaseFailPct"]), "detail": f"change {cost:.2f}%" if cost is not None else "missing costPer1kUsd"})
    throughput_change = _pct_change(baseline.get("throughputRps"), candidate.get("throughputRps"))
    throughput_drop = None if throughput_change is None else -throughput_change
    checks.append({"id": "throughput", "label": "Throughput drop", "status": _status(throughput_drop, thresholds["throughputDropWarnPct"], thresholds["throughputDropFailPct"]), "detail": f"drop {throughput_drop:.2f}%" if throughput_drop is not None else "missing throughputRps"})
    if baseline.get("errorRatePct") is None or candidate.get("errorRatePct") is None:
        checks.append({"id": "error-rate", "label": "Error-rate increase", "status": "incomplete", "detail": "missing errorRatePct"})
    else:
        delta_pp = candidate["errorRatePct"] - baseline["errorRatePct"]
        checks.append({"id": "error-rate", "label": "Error-rate increase", "status": _status(delta_pp, thresholds["errorRateIncreaseWarnPp"], thresholds["errorRateIncreaseFailPp"]), "detail": f"change {delta_pp:.2f} pp"})
    sample = candidate.get("sampleSize")
    checks.append({"id": "sample-size", "label": "Eval sample size", "status": "incomplete" if sample is None else ("fail" if sample < thresholds["minSampleSize"] else "pass"), "detail": f"candidate sampleSize {sample}, minimum {thresholds['minSampleSize']}"})
    for item_id in sorted(CHECKLIST_IDS):
        answer = (payload.get("checklist") or {}).get(item_id, "unanswered")
        if answer == "pass" or answer == "na":
            status = "pass"
        elif answer == "fail":
            status = "fail" if item_id in CRITICAL_CHECKLIST else "warn"
        else:
            status = "incomplete" if item_id in CRITICAL_CHECKLIST else "warn"
        checks.append({"id": f"checklist:{item_id}", "label": item_id, "status": status, "detail": answer})

    statuses = [c["status"] for c in checks]
    if "incomplete" in statuses:
        verdict = "INCOMPLETE"
    elif "fail" in statuses:
        verdict = "BLOCKED"
    elif "warn" in statuses:
        verdict = "CONDITIONAL PASS"
    else:
        verdict = "PASS"
    score = round(100 * statuses.count("pass") / len(statuses)) if checks else 0
    return {"verdict": verdict, "readinessScore": score, "checks": checks, "errors": []}
