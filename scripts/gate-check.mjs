#!/usr/bin/env node
/**
 * CI gate: evaluate an eval-JSON file and exit nonzero unless the verdict
 * is PASS or CONDITIONAL PASS. BLOCKED and INCOMPLETE fail the build —
 * a release gate that passes on missing evidence is not a gate.
 *
 * Usage:
 *   npm run build   # once, so the shared gate logic is compiled
 *   node scripts/gate-check.mjs examples/eval-pass.json
 *   GATE_API_URL=http://localhost:8787 node scripts/gate-check.mjs eval.json
 *   node scripts/gate-check.mjs eval.json --allow-conditional=false
 */
import fs from "node:fs";

const file = process.argv[2];
const allowConditional = !process.argv.includes("--allow-conditional=false");
if (!file) {
  console.error(
    "Usage: node scripts/gate-check.mjs <eval.json> [--allow-conditional=false]",
  );
  process.exit(2);
}

let evaluation;
try {
  evaluation = JSON.parse(fs.readFileSync(file, "utf8"));
} catch (err) {
  console.error(`Cannot read/parse ${file}: ${err.message}`);
  process.exit(2);
}

let result;
if (process.env.GATE_API_URL) {
  const res = await fetch(
    `${process.env.GATE_API_URL.replace(/\/$/, "")}/api/evaluate`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(evaluation),
    },
  );
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(
      `Gate API rejected the evaluation: ${(body.errors ?? [res.status]).join(" ")}`,
    );
    process.exit(2);
  }
  result = body;
} else {
  let gate;
  try {
    gate = await import("../dist-server/src/shared/gate.js");
  } catch {
    console.error(
      "Compiled gate logic not found. Run `npm run build` first, or set GATE_API_URL.",
    );
    process.exit(2);
  }
  const errors = gate.validateEvaluation(evaluation);
  if (errors.length) {
    console.error(`Invalid evaluation:\n- ${errors.join("\n- ")}`);
    process.exit(2);
  }
  result = gate.evaluateGate(evaluation);
}

console.log(
  `Verdict: ${result.verdict} (readiness ${result.readinessScore}/100)`,
);
for (const line of result.riskSummary) console.log(`- ${line}`);
for (const check of result.checks.filter((c) => c.status !== "pass")) {
  console.log(
    `[${check.status.toUpperCase()}] ${check.label} — ${check.detail}`,
  );
}

const ok =
  result.verdict === "PASS" ||
  (allowConditional && result.verdict === "CONDITIONAL PASS");
process.exit(ok ? 0 : 1);
