import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp, Store } from "../server/app";
import { blankEvaluation } from "../src/shared/gate";
import { DEMO_SCENARIOS } from "../src/shared/demos";

const app = () => createApp(new Store(":memory:"));

describe("API", () => {
  it("health + demos", async () => {
    const a = app();
    await request(a)
      .get("/api/health")
      .expect(200)
      .expect((r) => expect(r.body.ok).toBe(true));
    const demos = await request(a).get("/api/demos").expect(200);
    expect(demos.body).toHaveLength(3);
  });

  it("server recomputes the verdict (client cannot claim PASS)", async () => {
    const blocked = structuredClone(
      DEMO_SCENARIOS[2].evaluation,
    ) as unknown as Record<string, unknown>;
    blocked.verdict = "PASS"; // forged client claim must be ignored
    const r = await request(app())
      .post("/api/evaluate")
      .send(blocked)
      .expect(200);
    expect(r.body.verdict).toBe("BLOCKED");
  });

  it("rejects invalid payloads with 422", async () => {
    const ev = structuredClone(DEMO_SCENARIOS[0].evaluation);
    ev.thresholds.costIncreaseWarnPct = 99;
    ev.thresholds.costIncreaseFailPct = 10;
    await request(app()).post("/api/evaluate").send(ev).expect(422);
  });

  it("incomplete-save guard: final save rejected, explicit draft allowed", async () => {
    const a = app();
    const incomplete = blankEvaluation();
    const rejected = await request(a)
      .post("/api/evaluations")
      .send(incomplete)
      .expect(422);
    expect(rejected.body.errors.join(" ")).toMatch(/INCOMPLETE/);
    const draft = await request(a)
      .post("/api/evaluations")
      .send({ ...incomplete, draft: true })
      .expect(201);
    expect(draft.body.result.verdict).toBe("INCOMPLETE");
  });

  it("save / list / load / update / delete round-trip", async () => {
    const a = app();
    const created = await request(a)
      .post("/api/evaluations")
      .send(structuredClone(DEMO_SCENARIOS[0].evaluation))
      .expect(201);
    expect(created.body.result.verdict).toBe("PASS");
    const id = created.body.id as string;

    const list = await request(a).get("/api/evaluations").expect(200);
    expect(list.body).toHaveLength(1);

    const loaded = await request(a).get(`/api/evaluations/${id}`).expect(200);
    expect(loaded.body.title).toMatch(/faster-whisper/);

    // Editing demo data cannot launder provenance to "user".
    const updated = await request(a)
      .put(`/api/evaluations/${id}`)
      .send({ ...loaded.body, provenance: "user", title: "Edited demo" })
      .expect(200);
    expect(updated.body.provenance).toBe("demo-derived");

    const report = await request(a)
      .get(`/api/evaluations/${id}/report.md`)
      .expect(200);
    expect(report.text).toMatch(/DEMO DATA/);
    expect(report.text).toMatch(/Thresholds/);
    expect(report.text).toMatch(/Evaluated at/);

    await request(a).delete(`/api/evaluations/${id}`).expect(204);
    await request(a).get(`/api/evaluations/${id}`).expect(404);
  });

  it("import validates and recomputes without saving", async () => {
    const a = app();
    const r = await request(a)
      .post("/api/import")
      .send(structuredClone(DEMO_SCENARIOS[1].evaluation))
      .expect(200);
    expect(r.body.result.verdict).toBe("CONDITIONAL PASS");
    expect(r.body.evaluation.provenance).toBe("imported");
    const list = await request(a).get("/api/evaluations").expect(200);
    expect(list.body).toHaveLength(0);
    await request(a).post("/api/import").send({ nope: true }).expect(422);
  });
});
