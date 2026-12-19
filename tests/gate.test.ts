import { describe, expect, it } from "vitest";
import {
  blankEvaluation,
  evaluateGate,
  validateEvaluation,
} from "../src/shared/gate";
import { DEMO_SCENARIOS } from "../src/shared/demos";

describe("demo scenarios produce their labeled verdicts", () => {
  for (const demo of DEMO_SCENARIOS) {
    it(`${demo.id} -> ${demo.expected}`, () => {
      expect(validateEvaluation(demo.evaluation)).toEqual([]);
      expect(evaluateGate(structuredClone(demo.evaluation)).verdict).toBe(
        demo.expected,
      );
      expect(demo.evaluation.provenance).toBe("demo");
    });
  }
});

describe("gate logic", () => {
  it("is direction-aware: lower WER is an improvement, higher WER regresses", () => {
    const ev = structuredClone(DEMO_SCENARIOS[0].evaluation);
    expect(
      evaluateGate(ev).checks.find((c) => c.id === "quality")?.status,
    ).toBe("pass");
    ev.candidate.quality = 13.5; // WER up ~8.9% relative
    const result = evaluateGate(ev);
    expect(result.checks.find((c) => c.id === "quality")?.status).toBe("fail");
    expect(result.verdict).toBe("BLOCKED");
  });

  it("critical checklist failure blocks; non-critical only warns", () => {
    const ev = structuredClone(DEMO_SCENARIOS[0].evaluation);
    ev.checklist["ob-canary"] = "fail";
    expect(evaluateGate(ev).verdict).toBe("CONDITIONAL PASS");
    ev.checklist["rb-flag"] = "fail";
    expect(evaluateGate(ev).verdict).toBe("BLOCKED");
  });

  it("missing metrics or unanswered checklist => INCOMPLETE", () => {
    const ev = blankEvaluation();
    expect(evaluateGate(ev).verdict).toBe("INCOMPLETE");
    const demo = structuredClone(DEMO_SCENARIOS[0].evaluation);
    demo.candidate.p95Ms = null;
    expect(evaluateGate(demo).verdict).toBe("INCOMPLETE");
  });

  it("small eval sample warns instead of passing silently", () => {
    const ev = structuredClone(DEMO_SCENARIOS[0].evaluation);
    ev.candidate.sampleSize = 50;
    const result = evaluateGate(ev);
    expect(result.checks.find((c) => c.id === "sample")?.status).toBe("warn");
    expect(result.verdict).toBe("CONDITIONAL PASS");
  });

  it("readiness score and 30/60/90 plan derive from failed/warned checks", () => {
    const blocked = evaluateGate(structuredClone(DEMO_SCENARIOS[2].evaluation));
    expect(blocked.readinessScore).toBeLessThan(70);
    expect(blocked.plan).toHaveLength(3);
    expect(blocked.plan[0].items.length).toBeGreaterThan(0);
    expect(blocked.riskSummary.join(" ")).toMatch(/blocking/i);
  });
});

describe("validation", () => {
  it("rejects warn >= fail thresholds", () => {
    const ev = structuredClone(DEMO_SCENARIOS[0].evaluation);
    ev.thresholds.qualityRegressionWarnPct = 5;
    ev.thresholds.qualityRegressionFailPct = 3;
    expect(validateEvaluation(ev).join(" ")).toMatch(/warn < fail/);
  });

  it("rejects out-of-range thresholds and negative metrics", () => {
    const ev = structuredClone(DEMO_SCENARIOS[0].evaluation);
    ev.thresholds.minSampleSize = 0;
    ev.candidate.errorRatePct = 140;
    ev.baseline.p95Ms = -1;
    const errors = validateEvaluation(ev).join(" ");
    expect(errors).toMatch(/Minimum eval sample size/);
    expect(errors).toMatch(/errorRatePct must be <= 100/);
    expect(errors).toMatch(/must be >= 0/);
  });

  it("rejects p50 > p95 and unknown checklist items", () => {
    const ev = structuredClone(DEMO_SCENARIOS[0].evaluation);
    ev.baseline.p50Ms = 9999;
    ev.checklist["nope"] = "pass";
    const errors = validateEvaluation(ev).join(" ");
    expect(errors).toMatch(/p50 must be <= p95/);
    expect(errors).toMatch(/Unknown checklist item/);
  });
});
