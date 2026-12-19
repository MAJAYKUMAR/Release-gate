import {
  CHECKLIST,
  DEFAULT_THRESHOLDS,
  type ChecklistAnswer,
  type Evaluation,
} from "./gate.js";

/**
 * Demo scenarios. ALL numbers below are illustrative demo data invented for
 * this repository — they are not production measurements from any employer
 * or customer. Editing a demo keeps the "demo-derived" provenance label
 * until the evaluation is reset or a fresh one is created.
 */

function checklist(
  overrides: Record<string, ChecklistAnswer> = {},
): Record<string, ChecklistAnswer> {
  return {
    ...Object.fromEntries(
      CHECKLIST.map((c) => [c.id, "pass" as ChecklistAnswer]),
    ),
    ...overrides,
  };
}

export const DEMO_SCENARIOS: {
  id: string;
  label: string;
  expected: string;
  evaluation: Evaluation;
}[] = [
  {
    id: "whisper",
    label: "Demo: Whisper → faster-whisper (PASS)",
    expected: "PASS",
    evaluation: {
      title: "Demo — Whisper → faster-whisper migration",
      qualityMetric: "WER %",
      direction: "lower",
      baseline: {
        name: "Whisper (demo)",
        quality: 12.4,
        p50Ms: 820,
        p95Ms: 1450,
        p99Ms: 2100,
        throughputRps: 6.5,
        instance: "1× A10G (demo)",
        costPer1kUsd: 1.92,
        errorRatePct: 0.4,
        sampleSize: 2400,
      },
      candidate: {
        name: "faster-whisper (demo)",
        quality: 12.1,
        p50Ms: 310,
        p95Ms: 560,
        p99Ms: 840,
        throughputRps: 17.8,
        instance: "1× A10G (demo)",
        costPer1kUsd: 0.71,
        errorRatePct: 0.35,
        sampleSize: 2400,
      },
      thresholds: { ...DEFAULT_THRESHOLDS },
      checklist: checklist(),
      provenance: "demo",
      notes:
        "Demo data only — illustrative numbers, not production measurements.",
    },
  },
  {
    id: "qwen",
    label: "Demo: Qwen serving upgrade (CONDITIONAL)",
    expected: "CONDITIONAL PASS",
    evaluation: {
      title: "Demo — Qwen serving upgrade",
      qualityMetric: "Task success %",
      direction: "higher",
      baseline: {
        name: "Qwen baseline (demo)",
        quality: 81.2,
        p50Ms: 640,
        p95Ms: 1180,
        p99Ms: 1750,
        throughputRps: 22,
        instance: "1× L40S (demo)",
        costPer1kUsd: 0.84,
        errorRatePct: 0.6,
        sampleSize: 1800,
      },
      candidate: {
        name: "Qwen candidate (demo)",
        quality: 82.6,
        p50Ms: 720,
        p95Ms: 1330,
        p99Ms: 2010,
        throughputRps: 20.5,
        instance: "1× L40S (demo)",
        costPer1kUsd: 0.95,
        errorRatePct: 0.65,
        sampleSize: 1800,
      },
      thresholds: { ...DEFAULT_THRESHOLDS },
      checklist: checklist({ "ob-canary": "fail" }),
      provenance: "demo",
      notes:
        "Demo data only — quality improves, but p95/cost drift into warning territory and the canary plan is missing.",
    },
  },
  {
    id: "classifier",
    label: "Demo: Classification model swap (BLOCKED)",
    expected: "BLOCKED",
    evaluation: {
      title: "Demo — Classification model swap",
      qualityMetric: "F1",
      direction: "higher",
      baseline: {
        name: "Classifier v3 (demo)",
        quality: 0.912,
        p50Ms: 42,
        p95Ms: 88,
        p99Ms: 140,
        throughputRps: 410,
        instance: "CPU 4 vCPU (demo)",
        costPer1kUsd: 0.06,
        errorRatePct: 0.2,
        sampleSize: 5000,
      },
      candidate: {
        name: "Classifier v4 (demo)",
        quality: 0.868,
        p50Ms: 55,
        p95Ms: 121,
        p99Ms: 230,
        throughputRps: 330,
        instance: "CPU 4 vCPU (demo)",
        costPer1kUsd: 0.075,
        errorRatePct: 1.1,
        sampleSize: 5000,
      },
      thresholds: { ...DEFAULT_THRESHOLDS },
      checklist: checklist({ "rb-flag": "fail", "ob-alerts": "fail" }),
      provenance: "demo",
      notes:
        "Demo data only — quality regresses beyond the fail threshold and critical rollback/alerting items fail.",
    },
  },
];
