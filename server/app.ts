import express, { type Express } from "express";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildReport,
  evaluateGate,
  validateEvaluation,
  type Evaluation,
} from "../src/shared/gate.js";
import { DEMO_SCENARIOS } from "../src/shared/demos.js";

/**
 * Demo-grade persistence: a JSON file store (or in-memory with
 * DATA_FILE=":memory:"). This avoids native dependencies (better-sqlite3)
 * so `npm install` is reliable anywhere. For real multi-user deployment,
 * swap this store for Postgres/SQLite behind the same API — see README.
 */
export class Store {
  private items = new Map<string, Evaluation>();
  constructor(private file: string) {
    if (file !== ":memory:" && fs.existsSync(file)) {
      try {
        for (const ev of JSON.parse(
          fs.readFileSync(file, "utf8"),
        ) as Evaluation[]) {
          if (ev.id) this.items.set(ev.id, ev);
        }
      } catch {
        /* corrupt demo store: start empty rather than crash */
      }
    }
  }
  private persist() {
    if (this.file === ":memory:") return;
    fs.mkdirSync(path.dirname(path.resolve(this.file)), { recursive: true });
    fs.writeFileSync(
      this.file,
      JSON.stringify([...this.items.values()], null, 2),
    );
  }
  list() {
    return [...this.items.values()].sort((a, b) =>
      (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
    );
  }
  get(id: string) {
    return this.items.get(id);
  }
  save(ev: Evaluation) {
    this.items.set(ev.id!, ev);
    this.persist();
    return ev;
  }
  delete(id: string) {
    const ok = this.items.delete(id);
    if (ok) this.persist();
    return ok;
  }
}

export function createApp(
  store = new Store(process.env.DATA_FILE ?? "./data/evaluations.json"),
): Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.json({ limit: "256kb" }));

  const origins = (process.env.CORS_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && origins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader(
        "Access-Control-Allow-Methods",
        "GET,POST,PUT,DELETE,OPTIONS",
      );
    }
    if (req.method === "OPTIONS") return res.sendStatus(204);
    next();
  });

  app.get("/api/health", (_req, res) =>
    res.json({
      ok: true,
      service: "release-gate",
      time: new Date().toISOString(),
    }),
  );

  app.get("/api/demos", (_req, res) =>
    res.json(
      DEMO_SCENARIOS.map((d) => ({
        id: d.id,
        label: d.label,
        expected: d.expected,
        evaluation: d.evaluation,
      })),
    ),
  );

  /** Authoritative server-side recompute. The client preview is never trusted. */
  app.post("/api/evaluate", (req, res) => {
    const errors = validateEvaluation(req.body);
    if (errors.length) return res.status(422).json({ errors });
    res.json(evaluateGate(req.body as Evaluation));
  });

  /** Import an eval JSON document (same shape as POST /api/evaluations). Validates + recomputes, does not save. */
  app.post("/api/import", (req, res) => {
    const errors = validateEvaluation(req.body);
    if (errors.length) return res.status(422).json({ errors });
    const ev = { ...(req.body as Evaluation), provenance: "imported" as const };
    res.json({ evaluation: ev, result: evaluateGate(ev) });
  });

  app.get("/api/evaluations", (_req, res) =>
    res.json(store.list().map((ev) => ({ ...ev, result: evaluateGate(ev) }))),
  );

  app.get("/api/evaluations/:id", (req, res) => {
    const ev = store.get(req.params.id);
    if (!ev) return res.status(404).json({ errors: ["Evaluation not found."] });
    res.json({ ...ev, result: evaluateGate(ev) });
  });

  function guardSave(
    ev: Evaluation,
    draft: boolean,
    res: express.Response,
  ): boolean {
    const errors = validateEvaluation(ev);
    if (errors.length) {
      res.status(422).json({ errors });
      return false;
    }
    // Incomplete-save guard: missing evidence cannot be saved as a final
    // evaluation. Explicit drafts are allowed and stay visibly INCOMPLETE.
    const result = evaluateGate(ev);
    if (result.verdict === "INCOMPLETE" && !draft) {
      res.status(422).json({
        errors: [
          "Evaluation is INCOMPLETE — fill in the missing metrics/checklist items, or save explicitly as a draft.",
        ],
        result,
      });
      return false;
    }
    return true;
  }

  app.post("/api/evaluations", (req, res) => {
    const { draft, ...body } = req.body ?? {};
    const now = new Date().toISOString();
    const ev: Evaluation = {
      ...body,
      id: randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    if (!guardSave(ev, draft === true, res)) return;
    store.save(ev);
    res.status(201).json({ ...ev, result: evaluateGate(ev) });
  });

  app.put("/api/evaluations/:id", (req, res) => {
    const existing = store.get(req.params.id);
    if (!existing)
      return res.status(404).json({ errors: ["Evaluation not found."] });
    const { draft, ...body } = req.body ?? {};
    const ev: Evaluation = {
      ...body,
      id: existing.id,
      createdAt: existing.createdAt,
      updatedAt: new Date().toISOString(),
      // Provenance cannot be laundered: demo-derived data stays labeled.
      provenance:
        existing.provenance.startsWith("demo") && body.provenance === "user"
          ? "demo-derived"
          : body.provenance,
    };
    if (!guardSave(ev, draft === true, res)) return;
    store.save(ev);
    res.json({ ...ev, result: evaluateGate(ev) });
  });

  app.delete("/api/evaluations/:id", (req, res) => {
    if (!store.delete(req.params.id))
      return res.status(404).json({ errors: ["Evaluation not found."] });
    res.sendStatus(204);
  });

  app.get("/api/evaluations/:id/report.md", (req, res) => {
    const ev = store.get(req.params.id);
    if (!ev) return res.status(404).json({ errors: ["Evaluation not found."] });
    res.type("text/markdown").send(buildReport(ev, evaluateGate(ev)));
  });

  app.post("/api/report", (req, res) => {
    const errors = validateEvaluation(req.body);
    if (errors.length) return res.status(422).json({ errors });
    const ev = req.body as Evaluation;
    res.type("text/markdown").send(buildReport(ev, evaluateGate(ev)));
  });

  // Static client (production build) with SPA fallback.
  const clientDir = path.resolve(process.cwd(), "dist-client");
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir));
    app.get("*", (req, res, next) => {
      if (req.path.startsWith("/api/")) return next();
      res.sendFile(path.join(clientDir, "index.html"));
    });
  }

  app.use((_req, res) => res.status(404).json({ errors: ["Not found."] }));
  return app;
}
