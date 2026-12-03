import { describe, expect, it } from "vitest";
import { definePlaybook, type OpsMode } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { createOpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import { runOne, type AnyPlaybookRuntime, type OpsRunnerDeps } from "../../ops/index.js";
import { openCaseExecutor } from "./openCase.js";

/**
 * D-ORC40 (OPERATIONS-ORCHESTRATOR-PLAN, ORC-C4): a playbook opens its case through `followups.open_case`, under
 * the runner's mode. Watch records `would_act` and opens nothing; `act` opens the case through D-ORC8's door.
 */
const ORG = "00000000-0000-4000-8000-0000000000a1";
const RUN = "00000000-0000-4000-8000-0000000000a9";
const T0 = new Date("2026-12-03T15:00:00Z");

const request = (o: Record<string, unknown> = {}) => ({
  playbookKey: "idling", category: "idling", severity: "normal", subjectKind: "truck", subjectKey: "s-765", subjectName: "765",
  source: { kind: "idle_episode", id: "00000000-0000-4000-8000-0000000000e1" }, runId: RUN, at: "2026-12-03T14:30:00Z", windowDays: 3, ...o,
});

/** A follow_ups fake with nothing open or closed: the door opens a new case. */
function followUps() {
  return createSupabaseRecorder({
    tables: { follow_ups: (q) => (q.write?.method === "insert" ? { data: [{ id: "new-case" }] } : { data: [] }) },
    rpc: () => ({ data: null }),
  });
}
const inserts = (rec: ReturnType<typeof followUps>) => rec.forTable("follow_ups").filter((q) => q.write?.method === "insert").map((q) => q.write!.payload as Record<string, unknown>);

describe("openCaseExecutor — the effect, through openOrAttachCase", () => {
  it("opens the playbook's case under play:<key>, with its signal and run, and returns the case with the key it ran under", async () => {
    const rec = followUps();
    const out = await openCaseExecutor(rec.client, () => T0.getTime()).execute({ orgId: ORG, actionId: "a1", idempotencyKey: `run:${RUN}:call_line:1`, request: request() });
    expect(out).toEqual({ kind: "succeeded", result: { caseId: "new-case", how: "opened", idempotencyKey: `run:${RUN}:call_line:1` } });
    expect(inserts(rec)[0]).toMatchObject({
      org_id: ORG, rule_key: "play:idling", category: "idling", subject_kind: "truck", subject_samsara_id: "s-765",
      source_kind: "idle_episode", run_id: RUN, first_at: "2026-12-03T14:30:00.000Z",
    });
    expectOrgScoped(rec, ORG);
  });

  it("an engine case carries its kind in the rule key and may have no signal row", async () => {
    const rec = followUps();
    await openCaseExecutor(rec.client).execute({
      orgId: ORG, actionId: "a1", idempotencyKey: `run:${RUN}:limit:1`,
      request: request({ engineCase: "limit_breach", category: "maintenance", subjectKind: "connector", subjectKey: "idling", source: null, runId: null }),
    });
    expect(inserts(rec)[0]).toMatchObject({ rule_key: "play:idling:limit_breach", source_kind: null, source_id: null });
  });

  it("refuses an input outside the declaration, and a principal of another playbook, writing nothing", async () => {
    const rec = followUps();
    const ex = openCaseExecutor(rec.client);
    expect((await ex.execute({ orgId: ORG, actionId: "a1", idempotencyKey: "k", request: request({ category: "fuel" }) })).kind).toBe("failed");
    expect(await ex.execute({ orgId: ORG, actionId: "a1", idempotencyKey: "k", request: request(), principal: "policy:tires@1" })).toMatchObject({ kind: "failed" });
    expect(rec.forTable("follow_ups")).toHaveLength(0);
    // The runner's own principal for this playbook passes, version and all (D-ORC39).
    expect((await ex.execute({ orgId: ORG, actionId: "a1", idempotencyKey: "k", request: request(), principal: "policy:idling@3" })).kind).toBe("succeeded");
  });

  it("a driver's STOP opens its case from the stopped category alone, and no playbook's principal may ask for one (Q-ORC22)", async () => {
    const rec = followUps();
    const ex = openCaseExecutor(rec.client);
    const stop = { driverStop: { stoppedCategory: "idling" }, subjectKey: "sd-42", subjectName: "Ana Petrovic", at: "2026-12-03T14:30:00Z" };
    expect(await ex.execute({ orgId: ORG, actionId: "a1", idempotencyKey: "stop:in-1", request: stop, principal: "policy:idling@3" })).toMatchObject({ kind: "failed" });
    // The rule key, category and severity are derived, never sent: a request naming them is outside the declaration.
    expect((await ex.execute({ orgId: ORG, actionId: "a1", idempotencyKey: "k", request: { ...stop, category: "safety" } })).kind).toBe("failed");
    expect(rec.forTable("follow_ups")).toHaveLength(0);
    expect((await ex.execute({ orgId: ORG, actionId: "a1", idempotencyKey: "stop:in-1", request: stop })).kind).toBe("succeeded");
    expect(inserts(rec)[0]).toMatchObject({ org_id: ORG, rule_key: "stop:idling", category: "idling", severity: "normal", subject_kind: "driver", subject_samsara_id: "sd-42", run_id: null });
    // Nothing re-opens a STOP case: no policy, so the door never asks for a last close.
    expect(rec.rpcs()).toEqual([]);
    expectOrgScoped(rec, ORG);
  });

  it("a database error is an unknown outcome — recorded unverified, never repeated (D-ORC15)", async () => {
    const rec = createSupabaseRecorder({ tables: { follow_ups: () => ({ error: { code: "XX000", message: "boom" } }) } });
    expect(await openCaseExecutor(rec.client).execute({ orgId: ORG, actionId: "a1", idempotencyKey: "k", request: request() })).toMatchObject({ kind: "unknown" });
  });
});

describe("followups.open_case under the runner's mode — Watch never opens a case (D-ORC40)", () => {
  function world(mode: OpsMode) {
    const store = createOpsMemoryStore(() => T0, ORG);
    store.switches.playbookMode = mode;
    const rec = followUps();
    const contract = definePlaybook<{ idle: boolean }, "not_idle">({
      key: "idling", label: "Idling", version: 9, signals: ["idle_episodes"], facts: [{ key: "idle", maxAgeMs: 120_000, source: "samsara_positions" }], holdReasons: ["not_idle"],
      gate: (f) => (f.idle ? { act: true } : { hold: "not_idle" }), actions: ["followups.open_case"], recheckAfterMin: 15, maxAttempts: 2,
      escalation: [], caseCategory: "idling", severityOf: () => "normal", weeklyReport: { metrics: [] }, limits: { perDriverPerDay: 4, perOrgPerDay: 50 },
    });
    const runtime: AnyPlaybookRuntime = {
      contract,
      gather: async (_o, _r, at) => ({ facts: { idle: true }, observedAt: { idle: at.toISOString() } }),
      resolved: () => null,
      plan: (_f, run) => [{ stepKey: "call_line", capability: "followups.open_case", request: request({ runId: run.id }), driverId: null }],
    };
    const deps: OpsRunnerDeps = {
      store,
      playbooks: new Map([["idling", runtime]]),
      // The real registry (ACTION_REGISTRY) and the real executor: the only stand-in is the database.
      executors: { "followups.open_case": openCaseExecutor(rec.client, () => T0.getTime()) },
      audit: async () => true,
      dayStart: async () => "2026-12-03T06:00:00.000Z",
      worker: "runner-a",
      now: () => T0,
    };
    store.addRun({ playbook_key: "idling", playbook_version: 9 });
    return { store, rec, run: async () => runOne(deps, (await store.claimRuns("runner-a", 1, 300))[0]!) };
  }

  it("in Watch the run records would_act, the executor is never called, and follow_ups is never touched", async () => {
    const w = world("watch");
    expect(await w.run()).toBe("waiting");
    expect(w.store.steps.find((s) => s.kind === "act")).toMatchObject({ outcome: "would_act", mode: "watch", detail: { capability: "followups.open_case" } });
    expect(w.store.actions).toHaveLength(0);
    expect(w.rec.queries).toHaveLength(0);
  });

  it("switched off, nothing is decided and nothing is opened", async () => {
    const w = world("off");
    expect(await w.run()).toBe("cancelled");
    expect(w.rec.queries).toHaveLength(0);
  });

  it("in act the same plan opens the case through the door, as the playbook, and the outbox records which case", async () => {
    const w = world("act");
    expect(await w.run()).toBe("waiting");
    expect(inserts(w.rec)).toHaveLength(1);
    expect(inserts(w.rec)[0]).toMatchObject({ rule_key: "play:idling", run_id: w.store.runs[0]!.id });
    expect(w.store.actions[0]).toMatchObject({ status: "succeeded", principal: "policy:idling" });
    expectOrgScoped(w.rec, ORG);
  });
});
