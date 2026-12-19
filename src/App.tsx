import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CHECKLIST,
  THRESHOLD_RANGES,
  blankEvaluation,
  buildReport,
  evaluateGate,
  validateEvaluation,
  type ChecklistAnswer,
  type Evaluation,
  type GateResult,
  type ModelSide,
  type Thresholds,
} from "./shared/gate";
import { DEMO_SCENARIOS } from "./shared/demos";

type Saved = Evaluation & { result: GateResult };

const NUM_FIELDS: { key: keyof ModelSide; label: string; step: string }[] = [
  { key: "quality", label: "Quality", step: "any" },
  { key: "p50Ms", label: "p50 (ms)", step: "any" },
  { key: "p95Ms", label: "p95 (ms)", step: "any" },
  { key: "p99Ms", label: "p99 (ms)", step: "any" },
  { key: "throughputRps", label: "Throughput (req/s)", step: "any" },
  { key: "costPer1kUsd", label: "Cost / 1k req ($)", step: "any" },
  { key: "errorRatePct", label: "Error rate (%)", step: "any" },
  { key: "sampleSize", label: "Eval sample size", step: "1" },
];

export default function App() {
  const [ev, setEv] = useState<Evaluation>(() =>
    structuredClone(DEMO_SCENARIOS[0].evaluation),
  );
  const [serverResult, setServerResult] = useState<GateResult | null>(null);
  const [saved, setSaved] = useState<Saved[]>([]);
  const [message, setMessage] = useState<string>("");
  const [importText, setImportText] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const localErrors = useMemo(() => validateEvaluation(ev), [ev]);
  const localResult = useMemo(
    () => (localErrors.length ? null : evaluateGate(ev)),
    [ev, localErrors],
  );
  const result = serverResult ?? localResult;

  // Editing demo data keeps the demo-derived label until reset / new evaluation.
  const update = useCallback((next: Evaluation) => {
    setEv((prev) => ({
      ...next,
      provenance:
        prev.provenance.startsWith("demo") && next.provenance === "demo"
          ? "demo-derived"
          : next.provenance,
    }));
    setServerResult(null);
  }, []);
  const patch = (p: Partial<Evaluation>) => update({ ...ev, ...p });
  const patchSide = (side: "baseline" | "candidate", p: Partial<ModelSide>) =>
    update({ ...ev, [side]: { ...ev[side], ...p } });

  const refreshSaved = useCallback(async () => {
    try {
      const r = await fetch("/api/evaluations");
      if (r.ok) setSaved(await r.json());
    } catch {
      /* API offline: local preview still works */
    }
  }, []);
  useEffect(() => {
    void refreshSaved();
  }, [refreshSaved]);

  // Server-side verdict recompute (authoritative), debounced.
  useEffect(() => {
    if (localErrors.length) return;
    const id = setTimeout(async () => {
      try {
        const r = await fetch("/api/evaluate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(ev),
        });
        if (r.ok) setServerResult(await r.json());
      } catch {
        /* keep local preview */
      }
    }, 350);
    return () => clearTimeout(id);
  }, [ev, localErrors.length]);

  async function save(draft: boolean) {
    setMessage("");
    const url = ev.id ? `/api/evaluations/${ev.id}` : "/api/evaluations";
    const r = await fetch(url, {
      method: ev.id ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...ev, draft }),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMessage(
        `Save rejected: ${(body.errors ?? ["unknown error"]).join(" ")}`,
      );
      return;
    }
    setEv(body);
    setServerResult(body.result);
    setMessage(`Saved. Server verdict: ${body.result.verdict}.`);
    void refreshSaved();
  }

  async function remove(id: string) {
    await fetch(`/api/evaluations/${id}`, { method: "DELETE" });
    if (ev.id === id) setEv(blankEvaluation());
    void refreshSaved();
  }

  async function doImport(text: string) {
    setMessage("");
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      setMessage("Import failed: not valid JSON.");
      return;
    }
    const r = await fetch("/api/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      setMessage(`Import rejected: ${(body.errors ?? []).join(" ")}`);
      return;
    }
    setEv({ ...body.evaluation, id: undefined });
    setServerResult(body.result);
    setMessage(`Imported. Server verdict: ${body.result.verdict}.`);
  }

  function downloadReport() {
    if (!result) return;
    const blob = new Blob([buildReport(ev, result)], { type: "text/markdown" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "release-gate-report.md";
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const verdictClass = result
    ? result.verdict.replace(/ /g, "-").toLowerCase()
    : "incomplete";

  return (
    <div className="shell">
      <header className="topbar">
        <div>
          <h1>Release Gate</h1>
          <p className="sub">
            Model migration &amp; release readiness — baseline vs candidate,
            verdict recomputed server-side.
          </p>
        </div>
        <nav className="links">
          <a
            href="https://ajay-kumar-ml.vercel.app/"
            target="_blank"
            rel="noreferrer"
          >
            Portfolio
          </a>
          <a
            href="https://github.com/MAJAYKUMAR"
            target="_blank"
            rel="noreferrer"
          >
            GitHub
          </a>
        </nav>
      </header>

      <section className="toolbar card">
        <div className="row wrap">
          {DEMO_SCENARIOS.map((d) => (
            <button
              key={d.id}
              onClick={() => {
                setEv(structuredClone(d.evaluation));
                setServerResult(null);
                setMessage("");
              }}
            >
              {d.label}
            </button>
          ))}
          <button
            onClick={() => {
              setEv(blankEvaluation());
              setServerResult(null);
              setMessage("");
            }}
          >
            New evaluation
          </button>
        </div>
        {ev.provenance.startsWith("demo") && (
          <p className="demo-banner" role="note">
            ⚠ Demo data — illustrative numbers, not production measurements.
            {ev.provenance === "demo-derived" &&
              " You edited a demo scenario; it stays labeled demo-derived until you reset or start a new evaluation."}
          </p>
        )}
        {message && (
          <p className="message" role="status">
            {message}
          </p>
        )}
        {localErrors.length > 0 && (
          <ul className="errors">
            {localErrors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
      </section>

      <main className="grid">
        <section className="card">
          <h2>Evaluation</h2>
          <label>
            Title
            <input
              value={ev.title}
              onChange={(e) => patch({ title: e.target.value })}
            />
          </label>
          <div className="row">
            <label>
              Quality metric
              <input
                value={ev.qualityMetric}
                onChange={(e) => patch({ qualityMetric: e.target.value })}
              />
            </label>
            <label>
              Direction
              <select
                value={ev.direction}
                onChange={(e) =>
                  patch({
                    direction: e.target.value as Evaluation["direction"],
                  })
                }
              >
                <option value="higher">Higher is better</option>
                <option value="lower">Lower is better</option>
              </select>
            </label>
          </div>
          {(["baseline", "candidate"] as const).map((side) => (
            <fieldset key={side}>
              <legend>{side === "baseline" ? "Baseline" : "Candidate"}</legend>
              <label>
                Name
                <input
                  value={ev[side].name}
                  onChange={(e) => patchSide(side, { name: e.target.value })}
                />
              </label>
              <label>
                GPU / instance
                <input
                  value={ev[side].instance}
                  onChange={(e) =>
                    patchSide(side, { instance: e.target.value })
                  }
                  placeholder="e.g. 1× A10G"
                />
              </label>
              <div className="numgrid">
                {NUM_FIELDS.map((f) => (
                  <label key={f.key}>
                    {f.label}
                    <input
                      type="number"
                      step={f.step}
                      min="0"
                      value={(ev[side][f.key] as number | null) ?? ""}
                      onChange={(e) =>
                        patchSide(side, {
                          [f.key]:
                            e.target.value === ""
                              ? null
                              : Number(e.target.value),
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <label>
            Notes
            <textarea
              value={ev.notes ?? ""}
              onChange={(e) => patch({ notes: e.target.value })}
              rows={2}
            />
          </label>
        </section>

        <section className="card verdict-card">
          <h2>
            Verdict{" "}
            {serverResult ? (
              <span className="tag">server-recomputed</span>
            ) : (
              <span className="tag">local preview</span>
            )}
          </h2>
          {result ? (
            <>
              <div className={`verdict ${verdictClass}`}>{result.verdict}</div>
              <div className="score">
                Readiness <strong>{result.readinessScore}/100</strong>
                <div className="bar">
                  <div style={{ width: `${result.readinessScore}%` }} />
                </div>
              </div>
              <ul className="risk">
                {result.riskSummary.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <h3>Checks</h3>
              <ul className="checks">
                {result.checks.map((ch) => (
                  <li key={ch.id} className={ch.status}>
                    <span className="badge">{ch.status.toUpperCase()}</span>
                    <span>
                      <strong>{ch.label}</strong>
                      <br />
                      <small>{ch.detail}</small>
                    </span>
                  </li>
                ))}
              </ul>
              <h3>30 / 60 / 90 plan</h3>
              {result.plan.map((p) => (
                <div key={p.horizon}>
                  <strong>Next {p.horizon} days</strong>
                  <ul>
                    {p.items.map((i) => (
                      <li key={i}>{i}</li>
                    ))}
                  </ul>
                </div>
              ))}
              <p className="muted">Evaluated at {result.evaluatedAt}</p>
            </>
          ) : (
            <p className="muted">
              Fix the validation errors above to compute a verdict.
            </p>
          )}
          <div className="row wrap">
            <button
              className="primary"
              disabled={!!localErrors.length}
              onClick={() => void save(false)}
            >
              Save evaluation
            </button>
            <button
              disabled={!!localErrors.length}
              onClick={() => void save(true)}
            >
              Save as draft
            </button>
            <button disabled={!result} onClick={downloadReport}>
              Download report (.md)
            </button>
            <button onClick={() => window.print()}>Print report</button>
          </div>
          <p className="muted">
            Incomplete evaluations cannot be saved as final — the server rejects
            them. Drafts stay visibly INCOMPLETE.
          </p>
        </section>

        <section className="card">
          <h2>Thresholds</h2>
          <p className="muted">
            Warn must be &lt; fail. Ranges are enforced in the browser and again
            on the server.
          </p>
          <div className="numgrid">
            {(Object.keys(THRESHOLD_RANGES) as (keyof Thresholds)[]).map(
              (key) => (
                <label key={key}>
                  {THRESHOLD_RANGES[key].label}
                  <input
                    type="number"
                    step="any"
                    min={THRESHOLD_RANGES[key].min}
                    max={THRESHOLD_RANGES[key].max}
                    value={ev.thresholds[key]}
                    onChange={(e) =>
                      patch({
                        thresholds: {
                          ...ev.thresholds,
                          [key]: Number(e.target.value),
                        },
                      })
                    }
                  />
                </label>
              ),
            )}
          </div>

          <h2>Readiness checklist</h2>
          {(["Rollback", "Observability", "Security"] as const).map((group) => (
            <fieldset key={group}>
              <legend>{group}</legend>
              {CHECKLIST.filter((c) => c.group === group).map((item) => (
                <div className="checkrow" key={item.id}>
                  <span>
                    {item.label}{" "}
                    {item.critical && (
                      <span className="critical">critical — blocks</span>
                    )}
                  </span>
                  <select
                    aria-label={item.label}
                    value={ev.checklist[item.id] ?? "unanswered"}
                    onChange={(e) =>
                      patch({
                        checklist: {
                          ...ev.checklist,
                          [item.id]: e.target.value as ChecklistAnswer,
                        },
                      })
                    }
                  >
                    <option value="unanswered">Unanswered</option>
                    <option value="pass">Pass</option>
                    <option value="fail">Fail</option>
                    <option value="na">N/A</option>
                  </select>
                </div>
              ))}
            </fieldset>
          ))}
        </section>

        <section className="card">
          <h2>Saved evaluations</h2>
          {saved.length === 0 ? (
            <p className="muted">None saved yet.</p>
          ) : (
            <ul className="saved">
              {saved.map((s) => (
                <li key={s.id}>
                  <button
                    onClick={() => {
                      setEv(s);
                      setServerResult(s.result);
                    }}
                  >
                    {s.title}
                  </button>
                  <span
                    className={`badge ${s.result.verdict.replace(/ /g, "-").toLowerCase()}`}
                  >
                    {s.result.verdict}
                  </span>
                  <small>
                    {s.provenance} · {s.updatedAt}
                  </small>
                  <button className="danger" onClick={() => void remove(s.id!)}>
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          )}

          <h2>Import eval JSON</h2>
          <p className="muted">
            Paste an evaluation document (format in the README) or load a file.
            Import validates and recomputes server-side; it does not save.
          </p>
          <textarea
            rows={6}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder='{"title": "...", "qualityMetric": "WER %", "direction": "lower", ...}'
          />
          <div className="row wrap">
            <button onClick={() => void doImport(importText)}>
              Import pasted JSON
            </button>
            <button onClick={() => fileRef.current?.click()}>
              Import from file…
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) await doImport(await f.text());
              }}
            />
          </div>
        </section>
      </main>

      <footer className="footer">
        <p>
          Built by <strong>Ajay Kumar</strong>, AI/ML Engineer | MLOps &amp; ML
          Platform Lead. This gate is the same checklist behind my fractional{" "}
          <em>Production ML Platform Audit</em> — if your team is migrating
          models without a rollback/observability/security gate,{" "}
          <a
            href="https://ajay-kumar-ml.vercel.app/"
            target="_blank"
            rel="noreferrer"
          >
            see the portfolio
          </a>{" "}
          or{" "}
          <a
            href="https://github.com/MAJAYKUMAR"
            target="_blank"
            rel="noreferrer"
          >
            GitHub
          </a>
          .
        </p>
        <p className="muted">
          Demo scenarios are labeled demo data. No customer data, no internal
          metrics, no invented savings.
        </p>
      </footer>
    </div>
  );
}
