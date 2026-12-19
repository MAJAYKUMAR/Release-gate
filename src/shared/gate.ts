/**
 * Release Gate — shared gate logic.
 * Used identically by the React client (instant preview) and the Node server
 * (authoritative recompute). The server verdict always wins: a client can
 * never talk its way into a PASS by editing local state.
 */

export type Direction = "higher" | "lower";
export type Verdict = "PASS" | "CONDITIONAL PASS" | "BLOCKED" | "INCOMPLETE";
export type CheckStatus = "pass" | "warn" | "fail" | "incomplete";
export type ChecklistAnswer = "pass" | "fail" | "na" | "unanswered";
export type Provenance = "demo" | "demo-derived" | "user" | "imported";

export interface ModelSide {
  name: string;
  quality: number | null; // e.g. WER %, accuracy %, F1 — direction set on the evaluation
  p50Ms: number | null;
  p95Ms: number | null;
  p99Ms: number | null;
  throughputRps: number | null;
  instance: string; // GPU / instance type, free text
  costPer1kUsd: number | null;
  errorRatePct: number | null;
  sampleSize: number | null; // eval sample size behind the quality number
}

export interface Thresholds {
  qualityRegressionWarnPct: number; // relative regression vs baseline, %
  qualityRegressionFailPct: number;
  latencyP95IncreaseWarnPct: number;
  latencyP95IncreaseFailPct: number;
  costIncreaseWarnPct: number;
  costIncreaseFailPct: number;
  errorRateIncreaseWarnPp: number; // percentage points
  errorRateIncreaseFailPp: number;
  throughputDropWarnPct: number;
  throughputDropFailPct: number;
  minSampleSize: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = {
  qualityRegressionWarnPct: 1,
  qualityRegressionFailPct: 3,
  latencyP95IncreaseWarnPct: 10,
  latencyP95IncreaseFailPct: 25,
  costIncreaseWarnPct: 10,
  costIncreaseFailPct: 30,
  errorRateIncreaseWarnPp: 0.1,
  errorRateIncreaseFailPp: 0.5,
  throughputDropWarnPct: 10,
  throughputDropFailPct: 25,
  minSampleSize: 500,
};

/** Valid ranges for every threshold (client + server enforced). */
export const THRESHOLD_RANGES: Record<
  keyof Thresholds,
  { min: number; max: number; label: string }
> = {
  qualityRegressionWarnPct: {
    min: 0,
    max: 100,
    label: "Quality regression warn (%)",
  },
  qualityRegressionFailPct: {
    min: 0,
    max: 100,
    label: "Quality regression fail (%)",
  },
  latencyP95IncreaseWarnPct: {
    min: 0,
    max: 500,
    label: "p95 latency increase warn (%)",
  },
  latencyP95IncreaseFailPct: {
    min: 0,
    max: 500,
    label: "p95 latency increase fail (%)",
  },
  costIncreaseWarnPct: {
    min: 0,
    max: 500,
    label: "Cost / 1k increase warn (%)",
  },
  costIncreaseFailPct: {
    min: 0,
    max: 500,
    label: "Cost / 1k increase fail (%)",
  },
  errorRateIncreaseWarnPp: {
    min: 0,
    max: 100,
    label: "Error-rate increase warn (pp)",
  },
  errorRateIncreaseFailPp: {
    min: 0,
    max: 100,
    label: "Error-rate increase fail (pp)",
  },
  throughputDropWarnPct: {
    min: 0,
    max: 100,
    label: "Throughput drop warn (%)",
  },
  throughputDropFailPct: {
    min: 0,
    max: 100,
    label: "Throughput drop fail (%)",
  },
  minSampleSize: { min: 1, max: 10_000_000, label: "Minimum eval sample size" },
};

const WARN_FAIL_PAIRS: [keyof Thresholds, keyof Thresholds][] = [
  ["qualityRegressionWarnPct", "qualityRegressionFailPct"],
  ["latencyP95IncreaseWarnPct", "latencyP95IncreaseFailPct"],
  ["costIncreaseWarnPct", "costIncreaseFailPct"],
  ["errorRateIncreaseWarnPp", "errorRateIncreaseFailPp"],
  ["throughputDropWarnPct", "throughputDropFailPct"],
];

export interface ChecklistItemDef {
  id: string;
  group: "Rollback" | "Observability" | "Security";
  label: string;
  critical: boolean;
  remediation: string;
}

export const CHECKLIST: ChecklistItemDef[] = [
  {
    id: "rb-flag",
    group: "Rollback",
    label:
      "Traffic can be shifted back to baseline via config/flag without a redeploy",
    critical: true,
    remediation:
      "Add a runtime routing flag (or weighted traffic split) so rollback is a config change, then rehearse it.",
  },
  {
    id: "rb-artifact",
    group: "Rollback",
    label:
      "Baseline model artifact + config are versioned and still deployable",
    critical: true,
    remediation:
      "Pin the baseline artifact and serving config in the registry; verify a redeploy from the pinned version.",
  },
  {
    id: "rb-trigger",
    group: "Rollback",
    label: "Rollback triggers (metric + threshold + owner) are written down",
    critical: false,
    remediation:
      "Document numeric rollback triggers, the decision owner, and the maximum decision time.",
  },
  {
    id: "rb-data",
    group: "Rollback",
    label: "No irreversible data/schema migration ships with the candidate",
    critical: true,
    remediation:
      "Split irreversible migrations into a separate, later release with a backfill/rollback plan.",
  },
  {
    id: "ob-dash",
    group: "Observability",
    label:
      "Dashboard compares baseline vs candidate quality, latency, errors, cost",
    critical: false,
    remediation:
      "Build a side-by-side dashboard keyed by model version for quality proxy, p50/p95/p99, errors, and cost.",
  },
  {
    id: "ob-alerts",
    group: "Observability",
    label: "Alerts fire on error-rate, latency, and quality-proxy regressions",
    critical: true,
    remediation:
      "Add alert rules with paging thresholds tied to the gate thresholds; test with a synthetic breach.",
  },
  {
    id: "ob-logs",
    group: "Observability",
    label: "Requests log model version, latency, and outcome (no raw PII)",
    critical: true,
    remediation:
      "Emit structured logs with model version and outcome; scrub/avoid raw PII and secrets.",
  },
  {
    id: "ob-canary",
    group: "Observability",
    label: "Canary / shadow plan with staged traffic percentages exists",
    critical: false,
    remediation:
      "Define staged rollout (e.g. 1% → 10% → 50% → 100%) with bake time and exit criteria per stage.",
  },
  {
    id: "se-secrets",
    group: "Security",
    label:
      "No secrets in image, config, or logs; credentials via secret manager",
    critical: true,
    remediation:
      "Move credentials to the secret manager, rotate anything exposed, and scan the image/config in CI.",
  },
  {
    id: "se-deps",
    group: "Security",
    label: "Dependencies + base image scanned; no unpatched critical CVEs",
    critical: true,
    remediation:
      "Run image/dependency scanning (e.g. Trivy) in CI and patch or formally accept critical findings.",
  },
  {
    id: "se-input",
    group: "Security",
    label: "Input validation, size limits, and timeouts enforced at the edge",
    critical: false,
    remediation:
      "Enforce payload size limits, schema validation, and per-request timeouts before inference.",
  },
  {
    id: "se-access",
    group: "Security",
    label: "Serving endpoint auth + least-privilege IAM reviewed",
    critical: true,
    remediation:
      "Require authenticated access and scope the service role to only the buckets/queues it needs.",
  },
];

export interface Evaluation {
  id?: string;
  title: string;
  qualityMetric: string; // e.g. "WER %", "Accuracy %", "F1"
  direction: Direction;
  baseline: ModelSide;
  candidate: ModelSide;
  thresholds: Thresholds;
  checklist: Record<string, ChecklistAnswer>;
  provenance: Provenance;
  notes?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface Check {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  remediation?: string;
}

export interface GateResult {
  verdict: Verdict;
  readinessScore: number; // 0–100
  checks: Check[];
  riskSummary: string[];
  plan: { horizon: "30" | "60" | "90"; items: string[] }[];
  deltas: Record<string, number | null>;
  evaluatedAt: string;
}

const NUMERIC_FIELDS: (keyof ModelSide)[] = [
  "quality",
  "p50Ms",
  "p95Ms",
  "p99Ms",
  "throughputRps",
  "costPer1kUsd",
  "errorRatePct",
  "sampleSize",
];

export function emptySide(name = ""): ModelSide {
  return {
    name,
    quality: null,
    p50Ms: null,
    p95Ms: null,
    p99Ms: null,
    throughputRps: null,
    instance: "",
    costPer1kUsd: null,
    errorRatePct: null,
    sampleSize: null,
  };
}

export function blankEvaluation(): Evaluation {
  return {
    title: "Untitled evaluation",
    qualityMetric: "Accuracy %",
    direction: "higher",
    baseline: emptySide("Baseline"),
    candidate: emptySide("Candidate"),
    thresholds: { ...DEFAULT_THRESHOLDS },
    checklist: Object.fromEntries(
      CHECKLIST.map((c) => [c.id, "unanswered" as ChecklistAnswer]),
    ),
    provenance: "user",
  };
}

/** Structural + numeric validation. Returns human-readable errors (empty = valid). */
export function validateEvaluation(ev: unknown): string[] {
  const errors: string[] = [];
  if (!ev || typeof ev !== "object")
    return ["Evaluation must be a JSON object."];
  const e = ev as Partial<Evaluation>;
  if (!e.title || typeof e.title !== "string" || !e.title.trim())
    errors.push("title is required.");
  if (
    !e.qualityMetric ||
    typeof e.qualityMetric !== "string" ||
    !e.qualityMetric.trim()
  )
    errors.push('qualityMetric is required (e.g. "WER %").');
  if (e.direction !== "higher" && e.direction !== "lower")
    errors.push(
      'direction must be "higher" or "lower" (is higher quality-metric better?).',
    );

  for (const side of ["baseline", "candidate"] as const) {
    const s = e[side];
    if (!s || typeof s !== "object") {
      errors.push(`${side} is required.`);
      continue;
    }
    if (!s.name || typeof s.name !== "string" || !s.name.trim())
      errors.push(`${side}.name is required.`);
    for (const f of NUMERIC_FIELDS) {
      const v = s[f];
      if (v === null || v === undefined) continue; // missing => INCOMPLETE, not invalid
      if (typeof v !== "number" || !Number.isFinite(v))
        errors.push(`${side}.${f} must be a finite number or null.`);
      else if (v < 0) errors.push(`${side}.${f} must be >= 0.`);
    }
    if (typeof s.errorRatePct === "number" && s.errorRatePct > 100)
      errors.push(`${side}.errorRatePct must be <= 100.`);
    if (typeof s.sampleSize === "number" && !Number.isInteger(s.sampleSize))
      errors.push(`${side}.sampleSize must be a whole number.`);
    // Latency ordering sanity: p50 <= p95 <= p99 when present.
    const { p50Ms, p95Ms, p99Ms } = s;
    if (p50Ms != null && p95Ms != null && p50Ms > p95Ms)
      errors.push(`${side}: p50 must be <= p95.`);
    if (p95Ms != null && p99Ms != null && p95Ms > p99Ms)
      errors.push(`${side}: p95 must be <= p99.`);
  }

  const t = e.thresholds;
  if (!t || typeof t !== "object") errors.push("thresholds are required.");
  else {
    for (const key of Object.keys(THRESHOLD_RANGES) as (keyof Thresholds)[]) {
      const v = t[key];
      const r = THRESHOLD_RANGES[key];
      if (typeof v !== "number" || !Number.isFinite(v))
        errors.push(`thresholds.${key} must be a number.`);
      else if (v < r.min || v > r.max)
        errors.push(`${r.label} must be between ${r.min} and ${r.max}.`);
    }
    for (const [warn, fail] of WARN_FAIL_PAIRS) {
      if (
        typeof t[warn] === "number" &&
        typeof t[fail] === "number" &&
        t[warn] >= t[fail]
      )
        errors.push(
          `${THRESHOLD_RANGES[warn].label} must be < ${THRESHOLD_RANGES[fail].label} (warn < fail).`,
        );
    }
  }

  if (e.checklist && typeof e.checklist === "object") {
    for (const [id, v] of Object.entries(e.checklist)) {
      if (!CHECKLIST.some((c) => c.id === id))
        errors.push(`Unknown checklist item: ${id}.`);
      else if (!["pass", "fail", "na", "unanswered"].includes(v as string))
        errors.push(`checklist.${id} must be pass | fail | na | unanswered.`);
    }
  }
  return errors;
}

function pctChange(base: number, cand: number): number | null {
  if (base === 0) return cand === 0 ? 0 : null; // undefined relative change
  return ((cand - base) / Math.abs(base)) * 100;
}

function band(value: number, warn: number, fail: number): CheckStatus {
  if (value >= fail) return "fail";
  if (value >= warn) return "warn";
  return "pass";
}

const fmt = (n: number, d = 2) => Number(n.toFixed(d)).toString();

export function evaluateGate(ev: Evaluation, now = new Date()): GateResult {
  const checks: Check[] = [];
  const b = ev.baseline,
    c = ev.candidate,
    t = ev.thresholds;
  const deltas: Record<string, number | null> = {};

  // --- Quality (direction-aware) ---
  if (b.quality == null || c.quality == null) {
    checks.push({
      id: "quality",
      label: `Quality (${ev.qualityMetric})`,
      status: "incomplete",
      detail: "Baseline and candidate quality are both required.",
    });
    deltas.qualityRegressionPct = null;
  } else {
    const raw = pctChange(b.quality, c.quality);
    // Regression is positive when the candidate got worse, whichever direction is "better".
    const regression =
      raw === null ? null : ev.direction === "higher" ? -raw : raw;
    deltas.qualityRegressionPct = regression;
    if (regression === null) {
      checks.push({
        id: "quality",
        label: `Quality (${ev.qualityMetric})`,
        status: "incomplete",
        detail:
          "Baseline quality is 0, so a relative regression cannot be computed — use an absolute comparison and note it.",
      });
    } else {
      const status = band(
        regression,
        t.qualityRegressionWarnPct,
        t.qualityRegressionFailPct,
      );
      checks.push({
        id: "quality",
        label: `Quality (${ev.qualityMetric}, ${ev.direction} is better)`,
        status,
        detail: `${b.name} ${fmt(b.quality)} → ${c.name} ${fmt(c.quality)} (${regression <= 0 ? "improved" : "regressed"} ${fmt(Math.abs(regression))}% relative; warn ≥ ${t.qualityRegressionWarnPct}%, fail ≥ ${t.qualityRegressionFailPct}%).`,
        remediation:
          status === "pass"
            ? undefined
            : "Investigate the regression slice-by-slice (segment, language, traffic class); consider a larger eval, threshold tuning, or shipping behind a quality-gated canary.",
      });
    }
  }

  // --- Latency p95 (p50/p99 reported as deltas) ---
  for (const [key, label] of [
    ["p50Ms", "p50"],
    ["p95Ms", "p95"],
    ["p99Ms", "p99"],
  ] as const) {
    deltas[`${label}ChangePct`] =
      b[key] != null && c[key] != null ? pctChange(b[key]!, c[key]!) : null;
  }
  if (b.p95Ms == null || c.p95Ms == null) {
    checks.push({
      id: "latency",
      label: "Latency p95",
      status: "incomplete",
      detail: "Baseline and candidate p95 latency (ms) are both required.",
    });
  } else {
    const change = pctChange(b.p95Ms, c.p95Ms) ?? 0;
    const status = band(
      change,
      t.latencyP95IncreaseWarnPct,
      t.latencyP95IncreaseFailPct,
    );
    checks.push({
      id: "latency",
      label: "Latency p95",
      status,
      detail: `${fmt(b.p95Ms, 0)}ms → ${fmt(c.p95Ms, 0)}ms (${change >= 0 ? "+" : ""}${fmt(change)}%; warn ≥ +${t.latencyP95IncreaseWarnPct}%, fail ≥ +${t.latencyP95IncreaseFailPct}%). p50 ${deltas.p50ChangePct == null ? "n/a" : fmt(deltas.p50ChangePct) + "%"}, p99 ${deltas.p99ChangePct == null ? "n/a" : fmt(deltas.p99ChangePct) + "%"}.`,
      remediation:
        status === "pass"
          ? undefined
          : "Profile the candidate (batching, quantization, runtime flags, instance size) and re-measure under production-like concurrency.",
    });
  }

  // --- Throughput ---
  deltas.throughputChangePct =
    b.throughputRps != null && c.throughputRps != null
      ? pctChange(b.throughputRps, c.throughputRps)
      : null;
  if (b.throughputRps == null || c.throughputRps == null) {
    checks.push({
      id: "throughput",
      label: "Throughput",
      status: "incomplete",
      detail: "Baseline and candidate throughput (req/s) are both required.",
    });
  } else {
    const drop = -(deltas.throughputChangePct ?? 0);
    const status = band(drop, t.throughputDropWarnPct, t.throughputDropFailPct);
    checks.push({
      id: "throughput",
      label: "Throughput",
      status,
      detail: `${fmt(b.throughputRps, 1)} → ${fmt(c.throughputRps, 1)} req/s (${drop <= 0 ? "up" : "down"} ${fmt(Math.abs(drop))}%; warn ≥ ${t.throughputDropWarnPct}% drop, fail ≥ ${t.throughputDropFailPct}%).`,
      remediation:
        status === "pass"
          ? undefined
          : "Check saturation, batching, and autoscaling headroom at peak load before rollout.",
    });
  }

  // --- Cost per 1k ---
  deltas.costChangePct =
    b.costPer1kUsd != null && c.costPer1kUsd != null
      ? pctChange(b.costPer1kUsd, c.costPer1kUsd)
      : null;
  if (b.costPer1kUsd == null || c.costPer1kUsd == null) {
    checks.push({
      id: "cost",
      label: "Cost per 1k requests",
      status: "incomplete",
      detail:
        "Baseline and candidate cost per 1k requests (USD) are both required.",
    });
  } else {
    const change = deltas.costChangePct ?? 0;
    const status = band(change, t.costIncreaseWarnPct, t.costIncreaseFailPct);
    checks.push({
      id: "cost",
      label: "Cost per 1k requests",
      status,
      detail: `$${fmt(b.costPer1kUsd, 4)} → $${fmt(c.costPer1kUsd, 4)} (${change >= 0 ? "+" : ""}${fmt(change)}%; warn ≥ +${t.costIncreaseWarnPct}%, fail ≥ +${t.costIncreaseFailPct}%). Instances: ${b.instance || "unspecified"} → ${c.instance || "unspecified"}.`,
      remediation:
        status === "pass"
          ? undefined
          : "Right-size the instance/GPU, add batching or caching, or get explicit budget sign-off for the increase.",
    });
  }

  // --- Error rate ---
  deltas.errorRateChangePp =
    b.errorRatePct != null && c.errorRatePct != null
      ? c.errorRatePct - b.errorRatePct
      : null;
  if (b.errorRatePct == null || c.errorRatePct == null) {
    checks.push({
      id: "errors",
      label: "Error rate",
      status: "incomplete",
      detail: "Baseline and candidate error rate (%) are both required.",
    });
  } else {
    const pp = deltas.errorRateChangePp!;
    const status = band(
      pp,
      t.errorRateIncreaseWarnPp,
      t.errorRateIncreaseFailPp,
    );
    checks.push({
      id: "errors",
      label: "Error rate",
      status,
      detail: `${fmt(b.errorRatePct)}% → ${fmt(c.errorRatePct)}% (${pp >= 0 ? "+" : ""}${fmt(pp)} pp; warn ≥ +${t.errorRateIncreaseWarnPp} pp, fail ≥ +${t.errorRateIncreaseFailPp} pp).`,
      remediation:
        status === "pass"
          ? undefined
          : "Triage new error classes in shadow/canary traffic; do not widen rollout while errors are elevated.",
    });
  }

  // --- Eval sample size ---
  const minSample = Math.min(b.sampleSize ?? 0, c.sampleSize ?? 0);
  if (b.sampleSize == null || c.sampleSize == null) {
    checks.push({
      id: "sample",
      label: "Eval sample size",
      status: "incomplete",
      detail:
        "Eval sample size is required for both sides — a quality delta without n is not evidence.",
    });
  } else if (minSample < t.minSampleSize) {
    checks.push({
      id: "sample",
      label: "Eval sample size",
      status: "warn",
      detail: `Smallest eval n=${minSample} is below the minimum ${t.minSampleSize}; the quality delta may be noise.`,
      remediation: `Expand the eval set to at least ${t.minSampleSize} representative samples per side and re-run.`,
    });
  } else {
    checks.push({
      id: "sample",
      label: "Eval sample size",
      status: "pass",
      detail: `n=${b.sampleSize} (baseline) / n=${c.sampleSize} (candidate), minimum ${t.minSampleSize}.`,
    });
  }

  // --- Checklists ---
  for (const item of CHECKLIST) {
    const answer = ev.checklist?.[item.id] ?? "unanswered";
    if (answer === "unanswered") {
      checks.push({
        id: `cl-${item.id}`,
        label: `${item.group}: ${item.label}`,
        status: "incomplete",
        detail: "Not answered yet." + (item.critical ? " (critical)" : ""),
        remediation: item.remediation,
      });
    } else if (answer === "fail") {
      checks.push({
        id: `cl-${item.id}`,
        label: `${item.group}: ${item.label}`,
        status: item.critical ? "fail" : "warn",
        detail: item.critical
          ? "Critical item failed — blocks release."
          : "Non-critical item failed — must be fixed or explicitly accepted.",
        remediation: item.remediation,
      });
    } else {
      checks.push({
        id: `cl-${item.id}`,
        label: `${item.group}: ${item.label}`,
        status: "pass",
        detail: answer === "na" ? "Marked not applicable." : "Confirmed.",
      });
    }
  }

  const fails = checks.filter((ch) => ch.status === "fail");
  const warns = checks.filter((ch) => ch.status === "warn");
  const incomplete = checks.filter((ch) => ch.status === "incomplete");

  const verdict: Verdict =
    fails.length > 0
      ? "BLOCKED"
      : incomplete.length > 0
        ? "INCOMPLETE"
        : warns.length > 0
          ? "CONDITIONAL PASS"
          : "PASS";

  const readinessScore = Math.max(
    0,
    Math.min(
      100,
      100 - fails.length * 18 - warns.length * 6 - incomplete.length * 8,
    ),
  );

  const riskSummary: string[] = [];
  if (fails.length)
    riskSummary.push(
      `${fails.length} blocking failure(s): ${fails.map((f) => f.label).join("; ")}.`,
    );
  if (warns.length)
    riskSummary.push(
      `${warns.length} warning(s) needing a fix or explicit acceptance: ${warns.map((w) => w.label).join("; ")}.`,
    );
  if (incomplete.length)
    riskSummary.push(
      `${incomplete.length} item(s) incomplete — the gate cannot pass on missing evidence.`,
    );
  if (!riskSummary.length)
    riskSummary.push(
      "No blocking, warning, or incomplete items. Proceed with the staged rollout and keep rollback triggers armed.",
    );

  const actionable = [...fails, ...warns, ...incomplete].filter(
    (ch) => ch.remediation,
  );
  const plan: GateResult["plan"] = [
    {
      horizon: "30",
      items: actionable.slice(0, 4).map((ch) => ch.remediation!),
    },
    {
      horizon: "60",
      items: actionable.slice(4, 8).map((ch) => ch.remediation!),
    },
    { horizon: "90", items: actionable.slice(8).map((ch) => ch.remediation!) },
  ];
  if (!actionable.length) {
    plan[0].items = [
      "Ship via staged canary (1% → 10% → 50% → 100%) with bake time and rollback triggers armed.",
    ];
    plan[1].items = [
      "Compare live quality proxy, latency, errors, and cost against this gate's baseline for two weeks.",
    ];
    plan[2].items = [
      "Retire the baseline artifact only after the candidate holds the gate thresholds in production.",
    ];
  } else {
    if (!plan[1].items.length)
      plan[1].items = [
        "Re-run this gate after the 30-day fixes; widen canary only on PASS or accepted CONDITIONAL PASS.",
      ];
    if (!plan[2].items.length)
      plan[2].items = [
        "Automate this gate in CI (see scripts/gate-check.mjs) so regressions block merges, not releases.",
      ];
  }

  return {
    verdict,
    readinessScore,
    checks,
    riskSummary,
    plan,
    deltas,
    evaluatedAt: now.toISOString(),
  };
}

/** Markdown report: thresholds, checklist, timestamps, provenance. */
export function buildReport(ev: Evaluation, result: GateResult): string {
  const side = (s: ModelSide) =>
    `| ${s.name} | ${s.quality ?? "—"} | ${s.p50Ms ?? "—"} | ${s.p95Ms ?? "—"} | ${s.p99Ms ?? "—"} | ${s.throughputRps ?? "—"} | ${s.instance || "—"} | ${s.costPer1kUsd ?? "—"} | ${s.errorRatePct ?? "—"} | ${s.sampleSize ?? "—"} |`;
  const lines: string[] = [
    `# Release Gate report — ${ev.title}`,
    ``,
    `- **Verdict:** ${result.verdict} (readiness ${result.readinessScore}/100)`,
    `- **Evaluated at:** ${result.evaluatedAt}`,
    `- **Created:** ${ev.createdAt ?? "—"} · **Updated:** ${ev.updatedAt ?? "—"}`,
    `- **Data provenance:** ${ev.provenance}${ev.provenance.startsWith("demo") ? " — DEMO DATA, not production measurements" : ""}`,
    `- **Quality metric:** ${ev.qualityMetric} (${ev.direction} is better)`,
    ``,
    `## Baseline vs candidate`,
    ``,
    `| Model | Quality | p50 ms | p95 ms | p99 ms | req/s | GPU/instance | $/1k | Error % | Eval n |`,
    `|---|---|---|---|---|---|---|---|---|---|`,
    side(ev.baseline),
    side(ev.candidate),
    ``,
    `## Thresholds`,
    ``,
    ...Object.entries(ev.thresholds).map(
      ([k, v]) => `- ${THRESHOLD_RANGES[k as keyof Thresholds].label}: ${v}`,
    ),
    ``,
    `## Checks`,
    ``,
    ...result.checks.map(
      (ch) => `- [${ch.status.toUpperCase()}] ${ch.label} — ${ch.detail}`,
    ),
    ``,
    `## Risk summary`,
    ``,
    ...result.riskSummary.map((r) => `- ${r}`),
    ``,
    `## 30 / 60 / 90 plan`,
    ``,
    ...result.plan.flatMap((p) => [
      `### Next ${p.horizon} days`,
      ...p.items.map((i) => `- ${i}`),
      ``,
    ]),
    ev.notes ? `## Notes\n\n${ev.notes}\n` : ``,
    `---`,
    `Generated by Release Gate (Ajay Kumar — https://ajay-kumar-ml.vercel.app/). Demo data is labeled as such; verify all numbers against your own evals before shipping.`,
  ];
  return lines.join("\n");
}
