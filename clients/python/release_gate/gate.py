"""Local Release Gate evaluation logic (stdlib only).

Mirrors the TypeScript gate's core thresholds/checklist for Python ML
pipelines. For authoritative verdicts, use ReleaseGateClient against a
running server, which recomputes server-side.
"""
from __future__ import annotations

import json
import math
from pathlib import Path

from .policy import ARTIFACT_HASH_RE, apply_policy, validate_policy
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
    for side in ["baseline", "candidate"]:
        artifact_hash = (payload.get(side) or {}).get("artifactHash")
        if artifact_hash is not None and not ARTIFACT_HASH_RE.match(str(artifact_hash)):
            errors.append(f"{side}.artifactHash must be sha256:<64 hex> or 64 hex chars")
    for i, sl in enumerate(payload.get("slices") or []):
        if not isinstance(sl, dict) or not sl.get("name"):
            errors.append(f"slices[{i}].name is required")
            continue
        for field in ["quality", "baselineQuality", "p95Ms", "errorRatePct", "sampleSize"]:
            value = sl.get(field)
            if value is not None and (not isinstance(value, (int, float)) or value < 0):
                errors.append(f"slices[{i}].{field} must be a non-negative number or null")
    for i, approver in enumerate(payload.get("approvers") or []):
        if not isinstance(approver, dict) or not approver.get("name"):
            errors.append(f"approvers[{i}].name is required")
        elif approver.get("decision") not in ("approved", "pending", "rejected"):
            errors.append(f"approvers[{i}].decision must be approved|pending|rejected")
    if payload.get("policy") is not None:
        errors.extend(validate_policy(payload["policy"]))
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

def evaluate_local(payload: dict[str, Any], policy: dict[str, Any] | None = None) -> dict[str, Any]:
    payload = apply_policy(payload, policy)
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


    policy = payload.get("policy") or {}
    # --- Absolute SLO floors (candidate must clear them regardless of baseline) ---
    slo = policy.get("slo") or {}
    slo_rules = [
        ("slo-p95", "SLO max p95", candidate.get("p95Ms"), slo.get("maxP95Ms"), "max", "ms"),
        ("slo-p99", "SLO max p99", candidate.get("p99Ms"), slo.get("maxP99Ms"), "max", "ms"),
        ("slo-error-rate", "SLO max error rate", candidate.get("errorRatePct"), slo.get("maxErrorRatePct"), "max", "%"),
        ("slo-cost", "SLO max cost per 1k", candidate.get("costPer1kUsd"), slo.get("maxCostPer1kUsd"), "max", " USD"),
        ("slo-throughput", "SLO min throughput", candidate.get("throughputRps"), slo.get("minThroughputRps"), "min", " req/s"),
        ("slo-quality-min", "SLO min quality", candidate.get("quality"), slo.get("minQuality"), "min", ""),
        ("slo-quality-max", "SLO max quality", candidate.get("quality"), slo.get("maxQuality"), "max", ""),
        ("slo-sample", "SLO min sample size", candidate.get("sampleSize"), slo.get("minSampleSize"), "min", ""),
    ]
    for check_id, label, value, limit, kind, unit in slo_rules:
        if limit is None:
            continue
        if value is None:
            checks.append({"id": check_id, "label": label, "status": "incomplete", "detail": f"missing value; SLO {kind} {limit}{unit}"})
        else:
            ok = value <= limit if kind == "max" else value >= limit
            checks.append({"id": check_id, "label": label, "status": "pass" if ok else "fail", "detail": f"candidate {value}{unit} vs SLO {kind} {limit}{unit}"})
    # --- Slice / subgroup guardrails ---
    slice_policy = policy.get("slices") or {}
    severity = slice_policy.get("severity", "fail")
    for sl in payload.get("slices") or []:
        name = sl.get("name")
        problems, warnings = [], []
        reg = _pct_change(sl.get("baselineQuality"), sl.get("quality"))
        if reg is not None:
            regression = reg if payload["direction"] == "lower" else -reg
            fail_at = slice_policy.get("qualityRegressionFailPct")
            warn_at = slice_policy.get("qualityRegressionWarnPct")
            if fail_at is not None and regression > fail_at:
                problems.append(f"quality regression {regression:.2f}% > {fail_at}%")
            elif warn_at is not None and regression > warn_at:
                warnings.append(f"quality regression {regression:.2f}% > warn {warn_at}%")
        for field, key, unit in [("p95Ms", "maxP95Ms", "ms"), ("errorRatePct", "maxErrorRatePct", "%")]:
            if slice_policy.get(key) is not None and sl.get(field) is not None and sl[field] > slice_policy[key]:
                problems.append(f"{field} {sl[field]}{unit} > {slice_policy[key]}{unit}")
        if slice_policy.get("minSampleSize") is not None and (sl.get("sampleSize") or 0) < slice_policy["minSampleSize"]:
            warnings.append(f"sampleSize {sl.get('sampleSize')} < {slice_policy['minSampleSize']}")
        status = ("fail" if severity == "fail" else "warn") if problems else ("warn" if warnings else "pass")
        checks.append({"id": f"slice:{name}", "label": f"Slice {name}", "status": status, "detail": "; ".join(problems + warnings) or "within slice guardrails"})
    # --- Required evidence / artifact binding ---
    evidence = {
        "artifactHash": candidate.get("artifactHash"),
        "modelVersion": candidate.get("modelVersion"),
        "datasetVersion": payload.get("datasetVersion"),
        "configVersion": payload.get("configVersion"),
        "slices": payload.get("slices") or None,
        "approver": payload.get("approvers") or None,
        "rollbackPlan": payload.get("rollback") or policy.get("rollback"),
    }
    for key in policy.get("requiredEvidence") or []:
        present = evidence.get(key) is not None
        checks.append({"id": f"evidence:{key}", "label": f"Required evidence: {key}", "status": "pass" if present else "incomplete", "detail": "present" if present else "missing — policy requires it"})
    # --- Approver sign-off ---
    approvers = payload.get("approvers") or []
    if any(a.get("decision") == "rejected" for a in approvers):
        checks.append({"id": "approvals", "label": "Approver sign-off", "status": "fail", "detail": "an approver rejected this release"})
    elif policy.get("requiredApprovals"):
        approved = sum(1 for a in approvers if a.get("decision") == "approved")
        checks.append({"id": "approvals", "label": "Approver sign-off", "status": "pass" if approved >= policy["requiredApprovals"] else "incomplete", "detail": f"{approved}/{policy['requiredApprovals']} approvals recorded"})
    # --- Statistical confidence (opt-in): is the quality delta beyond noise? ---
    if policy.get("requireStatisticalConfidence"):
        bq, cq, bn, cn = baseline.get("quality"), candidate.get("quality"), baseline.get("sampleSize"), candidate.get("sampleSize")
        if None in (bq, cq, bn, cn) or not (0 <= bq <= 100 and 0 <= cq <= 100) or not bn or not cn:
            checks.append({"id": "statistical-confidence", "label": "Statistical confidence", "status": "incomplete", "detail": "needs quality in 0-100 and sample sizes on both sides"})
        else:
            se = math.sqrt(bq / 100 * (1 - bq / 100) / bn + cq / 100 * (1 - cq / 100) / cn) * 100
            delta = abs(cq - bq)
            checks.append({"id": "statistical-confidence", "label": "Statistical confidence", "status": "pass" if delta >= 1.96 * se else "warn", "detail": f"|delta| {delta:.2f}pp vs 95% margin ±{1.96 * se:.2f}pp (normal approx.)"})

    statuses = [c["status"] for c in checks]
    if "fail" in statuses:
        verdict = "BLOCKED"
    elif "incomplete" in statuses:
        verdict = "INCOMPLETE"
    elif "warn" in statuses:
        verdict = "CONDITIONAL PASS"
    else:
        verdict = "PASS"
    score = round(100 * statuses.count("pass") / len(statuses)) if checks else 0
    return {"verdict": verdict, "readinessScore": score, "checks": checks, "errors": []}
