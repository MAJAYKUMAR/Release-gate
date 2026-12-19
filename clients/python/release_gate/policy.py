"""Policy-as-code, audit receipts, PR comments, and webhook payloads.

Clean-room implementation inspired by common release-gate practice
(policy-as-code gates, evidence receipts, champion/challenger promotion).
Stdlib only: the YAML loader intentionally supports the small subset used by
Release Gate policy files (nested maps, lists of maps/scalars, scalars,
comments) so the client keeps zero dependencies. JSON policies support the
full format.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ARTIFACT_HASH_RE = re.compile(r"^(sha256:)?[0-9a-fA-F]{64}$")
EVIDENCE_KEYS = {
    "artifactHash", "modelVersion", "datasetVersion", "configVersion",
    "slices", "approver", "rollbackPlan",
}
SLO_KEYS = {
    "maxP50Ms", "maxP95Ms", "maxP99Ms", "maxErrorRatePct",
    "maxCostPer1kUsd", "minThroughputRps", "minQuality", "maxQuality",
    "minSampleSize",
}
SLICE_KEYS = {
    "qualityRegressionWarnPct", "qualityRegressionFailPct", "maxP95Ms",
    "maxErrorRatePct", "minSampleSize", "severity",
}


# ---------------------------------------------------------------- YAML subset
def _scalar(text: str) -> Any:
    text = text.strip()
    if text in ("", "~", "null", "None"):
        return None
    if text in ("true", "True"):
        return True
    if text in ("false", "False"):
        return False
    if (text.startswith('"') and text.endswith('"')) or (
        text.startswith("'") and text.endswith("'")
    ):
        return text[1:-1]
    if text.startswith("[") and text.endswith("]"):
        inner = text[1:-1].strip()
        return [_scalar(part) for part in inner.split(",")] if inner else []
    try:
        return int(text)
    except ValueError:
        pass
    try:
        return float(text)
    except ValueError:
        return text


def parse_yaml_subset(text: str) -> Any:
    """Parse the policy YAML subset: indentation maps, ``- `` lists, scalars."""
    lines: list[tuple[int, str]] = []
    for raw in text.splitlines():
        stripped = raw.split(" #", 1)[0].rstrip()
        if not stripped.strip() or stripped.strip().startswith("#"):
            continue
        indent = len(stripped) - len(stripped.lstrip(" "))
        lines.append((indent, stripped.strip()))
    if not lines:
        return {}

    pos = 0

    def parse_block(indent: int) -> Any:
        nonlocal pos
        if pos < len(lines) and lines[pos][1].startswith("- "):
            items: list[Any] = []
            while pos < len(lines) and lines[pos][0] == indent and lines[pos][1].startswith("- "):
                first = lines[pos][1][2:].strip()
                pos += 1
                if ":" in first and not first.startswith(("http", '"', "'")):
                    key, _, value = first.partition(":")
                    item: dict[str, Any] = {}
                    if value.strip():
                        item[key.strip()] = _scalar(value)
                    elif pos < len(lines) and lines[pos][0] > indent:
                        item[key.strip()] = parse_block(lines[pos][0])
                    else:
                        item[key.strip()] = None
                    # Remaining keys of this list item sit deeper than "- ".
                    while pos < len(lines) and lines[pos][0] > indent:
                        sub = parse_block(lines[pos][0])
                        if isinstance(sub, dict):
                            item.update(sub)
                        else:
                            break
                    items.append(item)
                else:
                    items.append(_scalar(first))
            return items
        mapping: dict[str, Any] = {}
        while pos < len(lines) and lines[pos][0] == indent and not lines[pos][1].startswith("- "):
            key, sep, value = lines[pos][1].partition(":")
            if not sep:
                raise ValueError(f"invalid policy YAML line: {lines[pos][1]!r}")
            pos += 1
            if value.strip():
                mapping[key.strip()] = _scalar(value)
            elif pos < len(lines) and lines[pos][0] > indent:
                mapping[key.strip()] = parse_block(lines[pos][0])
            else:
                mapping[key.strip()] = None
        return mapping

    result = parse_block(lines[0][0])
    if pos != len(lines):
        raise ValueError("could not parse policy YAML (check indentation)")
    return result


def load_policy(path: str | Path) -> dict[str, Any]:
    path = Path(path)
    text = path.read_text(encoding="utf-8")
    if path.suffix.lower() == ".json":
        policy = json.loads(text)
    else:
        policy = parse_yaml_subset(text)
    if not isinstance(policy, dict):
        raise ValueError("policy must be a mapping/object")
    errors = validate_policy(policy)
    if errors:
        raise ValueError("invalid policy: " + "; ".join(errors))
    return policy


def validate_policy(policy: dict[str, Any]) -> list[str]:
    errors: list[str] = []
    if not isinstance(policy, dict):
        return ["policy must be an object"]
    slo = policy.get("slo") or {}
    if not isinstance(slo, dict):
        errors.append("policy.slo must be an object")
    else:
        for key, value in slo.items():
            if key not in SLO_KEYS:
                errors.append(f"unknown policy.slo key {key}")
            elif not isinstance(value, (int, float)) or value < 0:
                errors.append(f"policy.slo.{key} must be a non-negative number")
    slices = policy.get("slices") or {}
    if not isinstance(slices, dict):
        errors.append("policy.slices must be an object")
    else:
        for key, value in slices.items():
            if key not in SLICE_KEYS:
                errors.append(f"unknown policy.slices key {key}")
            elif key == "severity" and value not in ("fail", "warn"):
                errors.append("policy.slices.severity must be fail|warn")
            elif key != "severity" and (not isinstance(value, (int, float)) or value < 0):
                errors.append(f"policy.slices.{key} must be a non-negative number")
        warn, fail = slices.get("qualityRegressionWarnPct"), slices.get("qualityRegressionFailPct")
        if warn is not None and fail is not None and warn > fail:
            errors.append("policy.slices qualityRegressionWarnPct must be <= fail")
    for key in policy.get("requiredEvidence") or []:
        if key not in EVIDENCE_KEYS:
            errors.append(f"unknown requiredEvidence {key}")
    approvals = policy.get("requiredApprovals")
    if approvals is not None and (not isinstance(approvals, int) or approvals < 0):
        errors.append("policy.requiredApprovals must be a non-negative integer")
    return errors


def apply_policy(payload: dict[str, Any], policy: dict[str, Any] | None) -> dict[str, Any]:
    """Return a copy with policy thresholds merged and the policy attached.

    Explicit thresholds in the evaluation win over policy thresholds only
    when the policy does not set them; policy is the org-level floor, so
    policy thresholds override evaluation thresholds.
    """
    merged = json.loads(json.dumps(payload))
    effective = policy or merged.get("policy")
    if effective:
        thresholds = dict(merged.get("thresholds") or {})
        thresholds.update(effective.get("thresholds") or {})
        merged["thresholds"] = thresholds
        merged["policy"] = effective
    return merged


# ------------------------------------------------------------------- receipts
def canonical_json(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)


def sha256_hex(value: Any) -> str:
    data = value if isinstance(value, (bytes, str)) else canonical_json(value)
    if isinstance(data, str):
        data = data.encode("utf-8")
    return hashlib.sha256(data).hexdigest()


def build_receipt(
    payload: dict[str, Any],
    result: dict[str, Any],
    *,
    generated_at: str | None = None,
) -> dict[str, Any]:
    """Hash-bound audit receipt (not a cryptographic signature).

    The receipt binds the exact evaluation+policy input (``inputHash``) to
    the verdict and checks; ``receiptHash`` covers the receipt body so any
    later edit is detectable. Approver sign-off fields are recorded as
    supplied — Release Gate does not claim to verify identities.
    """
    policy = payload.get("policy") or {}
    receipt: dict[str, Any] = {
        "receiptVersion": 1,
        "kind": "release-gate/hash-bound-receipt",
        "generatedAt": generated_at or datetime.now(timezone.utc).isoformat(),
        "title": payload.get("title"),
        "provenance": payload.get("provenance", "user"),
        "champion": (payload.get("baseline") or {}).get("name"),
        "challenger": (payload.get("candidate") or {}).get("name"),
        "artifact": {
            "modelVersion": (payload.get("candidate") or {}).get("modelVersion"),
            "artifactHash": (payload.get("candidate") or {}).get("artifactHash"),
            "datasetVersion": payload.get("datasetVersion"),
            "configVersion": payload.get("configVersion"),
        },
        "policy": {"name": policy.get("name"), "version": policy.get("version")},
        "verdict": result.get("verdict"),
        "readinessScore": result.get("readinessScore"),
        "checks": result.get("checks", []),
        "approvers": payload.get("approvers") or [],
        "rollback": payload.get("rollback") or policy.get("rollback"),
        "inputHash": "sha256:" + sha256_hex(payload),
        "signing": "hash-bound only; not a cryptographic signature",
    }
    receipt["receiptHash"] = "sha256:" + sha256_hex(receipt)
    return receipt


def receipt_markdown(receipt: dict[str, Any]) -> str:
    lines = [
        f"# Release Gate receipt — {receipt.get('title')}",
        "",
        f"- **Verdict:** {receipt.get('verdict')} (readiness {receipt.get('readinessScore')}/100)",
        f"- **Generated:** {receipt.get('generatedAt')}",
        f"- **Champion → challenger:** {receipt.get('champion')} → {receipt.get('challenger')}",
        f"- **Artifact:** model {receipt['artifact'].get('modelVersion') or '—'} · "
        f"dataset {receipt['artifact'].get('datasetVersion') or '—'} · "
        f"hash `{receipt['artifact'].get('artifactHash') or '—'}`",
        f"- **Policy:** {receipt['policy'].get('name') or '—'} {receipt['policy'].get('version') or ''}".rstrip(),
        f"- **Input hash:** `{receipt.get('inputHash')}`",
        f"- **Receipt hash:** `{receipt.get('receiptHash')}` ({receipt.get('signing')})",
        "",
        "## Checks",
        "",
    ]
    lines += [
        f"- [{c['status'].upper()}] {c['label']} — {c['detail']}"
        for c in receipt.get("checks", [])
    ]
    lines += ["", "## Approver sign-off", ""]
    if receipt.get("approvers"):
        lines += [
            f"- {a.get('name')} ({a.get('role', 'approver')}): {a.get('decision')}"
            + (f" at {a['at']}" if a.get("at") else "")
            for a in receipt["approvers"]
        ]
    else:
        lines.append("- No approvers recorded.")
    return "\n".join(lines) + "\n"


def pr_comment_markdown(payload: dict[str, Any], result: dict[str, Any]) -> str:
    """GitHub PR comment body (generator only; posting stays with CI)."""
    icon = {"PASS": "✅", "CONDITIONAL PASS": "⚠️", "BLOCKED": "⛔", "INCOMPLETE": "❔"}
    verdict = result.get("verdict")
    lines = [
        f"## {icon.get(verdict, '')} Release Gate: {verdict}",
        "",
        f"**{payload.get('title')}** — readiness {result.get('readinessScore')}/100 · "
        f"champion `{(payload.get('baseline') or {}).get('name')}` → "
        f"challenger `{(payload.get('candidate') or {}).get('name')}`",
        "",
        "| Check | Status | Detail |",
        "|---|---|---|",
    ]
    for check in result.get("checks", []):
        detail = str(check["detail"]).replace("|", "\\|")
        lines.append(f"| {check['label']} | {check['status'].upper()} | {detail} |")
    lines += [
        "",
        f"Input hash: `sha256:{sha256_hex(payload)}` · generated by Release Gate "
        "(hash-bound receipt available via `release-gate receipt`).",
    ]
    return "\n".join(lines) + "\n"


def webhook_payload(payload: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
    """Dry-run webhook body (Slack-compatible text + structured fields)."""
    verdict = result.get("verdict")
    return {
        "event": "release_gate.verdict",
        "text": f"Release Gate: {verdict} — {payload.get('title')} "
        f"(readiness {result.get('readinessScore')}/100)",
        "verdict": verdict,
        "readinessScore": result.get("readinessScore"),
        "title": payload.get("title"),
        "champion": (payload.get("baseline") or {}).get("name"),
        "challenger": (payload.get("candidate") or {}).get("name"),
        "failedChecks": [c["id"] for c in result.get("checks", []) if c["status"] == "fail"],
        "warnedChecks": [c["id"] for c in result.get("checks", []) if c["status"] == "warn"],
        "inputHash": "sha256:" + sha256_hex(payload),
        "dryRun": True,
    }
