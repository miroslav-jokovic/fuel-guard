import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { supabaseOpsStore, type OpsRunRow } from "./store.js";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const run = { id: "00000000-0000-4000-8000-0000000000e1", created_at: "2026-12-03T15:00:00Z", playbook_version: 1, version: 2 } as OpsRunRow;

describe("ops store (ORC-K3) — org-scoped, and the global switch fails closed", () => {
  it("every table read names its org; the global switch is the one table with none (0700)", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_global_switch: [{ disabled: false }] } });
    const store = supabaseOpsStore(rec.client);
    await store.readSwitches(ORG, "idling");
    await store.readAction(ORG, "00000000-0000-4000-8000-0000000000f1");
    await store.readStep(ORG, run, "message_driver", 1);
    await store.countSteps(ORG, "idling", ["acted"], "2026-12-03T06:00:00Z", "d1");
    await store.countWaits(ORG, run, new Date("2026-12-03T15:00:00Z"));
    await store.lastActAt(ORG, run);
    await store.runsForSources(ORG, "idling", "idle_episode", ["e1"], "2026-12-03T00:00:00Z");
    await store.recentActs(ORG, "idling", ["would_act"], "2026-12-03T00:00:00Z");
    expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
  });

  it("the wake sweep calls 0725 with its look-back and events, keys only where named, and carries each woken run's own org (ORC-W2)", async () => {
    const rec = createSupabaseRecorder({ rpc: { ops_wake_from_events: [{ org_id: ORG, run_id: run.id, run_created_at: run.created_at, event_id: "e1", event_kind: "completed", event_key: "call:summary", playbook_key: "idling" }] } });
    const woke = await supabaseOpsStore(rec.client).wakeFromEvents("2026-12-03T14:50:00Z", [{ kind: "replied" }, { kind: "completed", key: "call:summary" }]);
    expect(rec.rpcs()).toEqual([{ fn: "ops_wake_from_events", args: { p_since: "2026-12-03T14:50:00Z", p_events: [{ kind: "replied" }, { kind: "completed", key: "call:summary" }] } }]);
    expect(woke).toEqual([{ orgId: ORG, runId: run.id, eventId: "e1", eventKind: "completed", eventKey: "call:summary", playbookKey: "idling" }]);
  });

  it("the switches read the playbook's row and the org cap row together, and the fleet-wide act (ORC-K6)", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        ops_global_switch: [{ disabled: false }],
        ops_playbook_settings: [
          { playbook_key: "idling", mode: "act", pilot_vehicle_ids: ["v1"], holdout_vehicle_ids: [], pilot_all: true, limits: { perOrgPerDay: 5 } },
          { playbook_key: "*", mode: "confirm", pilot_vehicle_ids: [], holdout_vehicle_ids: [], limits: null },
        ],
      },
    });
    expect(await supabaseOpsStore(rec.client).readSwitches(ORG, "idling")).toEqual({
      globalDisabled: false, unreadable: false, playbookMode: "act", orgCap: "confirm", pilotVehicleIds: ["v1"], holdoutVehicleIds: [], pilotAll: true, limits: { perOrgPerDay: 5 },
    });
  });

  it.each([
    ["the row is missing", { data: [] }],
    ["the read errors (0700 not applied yet)", { data: null, error: { message: 'relation "ops_global_switch" does not exist' } }],
    ["the switch is on", { data: [{ disabled: true }] }],
  ])("global switch reads DISABLED when %s", async (_why, fixture) => {
    const rec = createSupabaseRecorder({ tables: { ops_global_switch: fixture } });
    const sw = await supabaseOpsStore(rec.client).readSwitches(ORG, "idling");
    expect(sw.globalDisabled).toBe(true);
    // Only a FAILED read is unreadable (the runner holds on it); a missing row or the switch on is a real "off".
    expect(sw.unreadable).toBe("error" in fixture);
  });

  it("a settle names the version it read, so a stale runner's settle is refused in SQL", async () => {
    const rec = createSupabaseRecorder({ rpc: { ops_settle_run: {} } });
    await supabaseOpsStore(rec.client).settleRun(run, "runner-a", { event: "wait", dueAt: "2026-12-03T15:15:00Z" });
    expect(rec.rpcs()).toEqual([
      { fn: "ops_settle_run", args: expect.objectContaining({ p_run: run.id, p_version: 2, p_worker: "runner-a", p_event: "wait", p_due_at: "2026-12-03T15:15:00Z", p_reason: null }) },
    ]);
  });

  it("recentActs names each act's signal through its run, and its driver from the step (ORC-K3b)", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        ops_playbook_steps: [{ run_id: run.id, run_created_at: run.created_at, step_key: "first", detail: { playbook: "idling", driverId: "d1" }, created_at: "2026-12-03T15:20:00Z" }],
        ops_playbook_runs: [{ id: run.id, source_id: "episode-1" }],
      },
    });
    expect(await supabaseOpsStore(rec.client).recentActs(ORG, "idling", ["would_act"], "2026-12-02T15:00:00Z")).toEqual([
      { runId: run.id, sourceId: "episode-1", stepKey: "first", driverId: "d1", at: "2026-12-03T15:20:00Z" },
    ]);
    expectOrgScoped(rec, ORG);
  });

  it("the rails' reads and writes name the org: pending actions, act counts and a deferral (ORC-K6)", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        ops_playbook_steps: [{ run_id: run.id, run_created_at: run.created_at, step_key: "first", action_id: "a1", detail: { playbook: "idling" }, created_at: "2026-12-03T15:20:00Z" }],
        ops_actions: [{ id: "a1", approved_by: "u1" }],
      },
      rpc: { ops_defer_action: "pending" },
    });
    const store = supabaseOpsStore(rec.client);
    await store.pendingActions(ORG, run);
    expect(await store.countActs(ORG, "idling", "2026-12-03T06:00:00Z", "d1")).toMatchObject({ approvedPending: 1, unapprovedPending: 0 });
    expect(await store.deferAction(ORG, "a1", "2026-12-03T16:00:00Z", "quiet_hours", 600)).toBe("pending");
    expect(rec.rpcs()).toEqual([{ fn: "ops_defer_action", args: { p_org: ORG, p_action: "a1", p_until: "2026-12-03T16:00:00Z", p_reason: "quiet_hours", p_max_defer_min: 600 } }]);
    expectOrgScoped(rec, ORG);
  });

  it("the harm sweep reads across orgs once, then bounds every read by the orgs its flags name, and skips a case already opened", async () => {
    const flagged = { org_id: ORG, action_id: "a1", created_at: "2026-12-03T15:30:00Z" };
    const rec = createSupabaseRecorder({
      tables: {
        ops_action_events: [flagged],
        ops_actions: (q: { filters(): Array<{ col: string }> }) =>
          q.filters().some((f) => f.col === "idempotency_key") ? [] : [{ id: "a1", org_id: ORG, run_id: run.id, run_created_at: run.created_at, attempt: 1 }],
        ops_promotions: [{ evidence: { breaker: { actionId: "a1" } } }],
        ops_playbook_runs: [{ ...run, org_id: ORG, playbook_key: "idling" }],
      } as never,
    });
    const due = await supabaseOpsStore(rec.client).harmCasesDue("2026-12-02T15:00:00Z");
    expect(due).toEqual([expect.objectContaining({ actionId: "a1", attempt: 1, kind: "breaker_tripped", flaggedAt: flagged.created_at })]);
    expectOrgScoped(rec, ORG, { exempt: ["ops_action_events"] });
  });

  it("the detector and spacing reads page to the end instead of stopping at a silent cap (audit 2026-12-03, defect 4)", async () => {
    // A full first page means "there may be more": the read asks again until a page comes back short.
    const step = (i: number) => ({ run_id: run.id, run_created_at: run.created_at, step_key: `s${i}`, detail: { driverId: null }, created_at: "2026-12-03T15:20:00Z" });
    const runRow = (i: number) => ({ source_id: `episode-${i}`, state: "resolved", reason: null, created_at: "2026-12-08T19:13:57.559899+00:00" });
    const rec = createSupabaseRecorder({
      tables: {
        ops_playbook_steps: { pages: [Array.from({ length: 1000 }, (_, i) => step(i)), [step(1000)]] },
        ops_playbook_runs: (q) =>
          q.filters().some((f) => f.col === "source_kind") ? { pages: [Array.from({ length: 1000 }, (_, i) => runRow(i)), [runRow(1000)]] } : [{ id: run.id, source_id: "episode-1" }],
      },
    });
    const store = supabaseOpsStore(rec.client);
    expect(await store.recentActs(ORG, "idling", ["would_act"], "2026-12-02T15:00:00Z")).toHaveLength(1001);
    expect(await store.runsForSources(ORG, "idling", "idle_episode", ["e1"], "2026-12-02T15:00:00Z")).toHaveLength(1001);
    expectOrgScoped(rec, ORG);
  });

  it("D-RW62: a used-up run is shadowExhausted only when it recorded would_act and never acted, and steps are read only for used-up runs", async () => {
    const at = "2026-12-08T19:13:00+00:00";
    const runs = [
      { id: "r-shadow", source_id: "s1", state: "held", reason: "attempts_exhausted", created_at: at },
      { id: "r-acted", source_id: "s2", state: "held", reason: "attempts_exhausted", created_at: at },
      { id: "r-data", source_id: "s3", state: "held", reason: "stale_fact: reading", created_at: at },
    ];
    const steps = [
      { id: "1", run_id: "r-shadow", outcome: "would_act" },
      { id: "2", run_id: "r-acted", outcome: "would_act" },
      { id: "3", run_id: "r-acted", outcome: "acted" },
    ];
    const rec = createSupabaseRecorder({ tables: { ops_playbook_runs: runs, ops_playbook_steps: steps } });
    const got = await supabaseOpsStore(rec.client).runsForSources(ORG, "repair_work_orders", "repair_work_order", ["s1", "s2", "s3"], "2026-12-08T00:00:00Z");
    expect(got.map((r) => [r.sourceId, r.shadowExhausted])).toEqual([["s1", true], ["s2", false], ["s3", false]]);
    const stepRead = rec.forTable("ops_playbook_steps")[0]!.filters().find((f) => f.col === "run_id");
    expect(stepRead?.val).toEqual(["r-shadow", "r-acted"]);
    expectOrgScoped(rec, ORG);

    const none = createSupabaseRecorder({ tables: { ops_playbook_runs: [runs[2]] } });
    await supabaseOpsStore(none.client).runsForSources(ORG, "repair_work_orders", "repair_work_order", ["s3"], "2026-12-08T00:00:00Z");
    expect(none.forTable("ops_playbook_steps")).toEqual([]);
  });

  it("a turn step goes through 0715 ops_record_turn, which also counts its tokens into the month; other kinds through ops_record_step", async () => {
    const rec = createSupabaseRecorder({ rpc: () => [{ step_id: "s1", replayed: false }] });
    const store = supabaseOpsStore(rec.client);
    const ai = { model: "claude-opus-5-5", requestedModel: "claude-opus-5-5", promptVersion: 1, inputTokens: 10, cacheReadTokens: 20, cacheWriteTokens: 0, outputTokens: 5, costMicroUsd: 1, latencyMs: 9, stopReason: "tool_use", fellBack: false, toolErrors: 0 };
    await store.recordStep({ orgId: ORG, run, stepKey: "turn_1", attempt: 1, kind: "turn", outcome: "done", principal: "policy:idling", ai, detail: { round: 1 } });
    await store.recordStep({ orgId: ORG, run, stepKey: "decide", attempt: 1, kind: "decide", outcome: "done", principal: "policy:idling" });
    expect(rec.rpcs().map((r) => r.fn)).toEqual(["ops_record_turn", "ops_record_step"]);
    expect(rec.rpcs()[0]!.args).toMatchObject({ p_org: ORG, p_run: run.id, p_step_key: "turn_1", p_outcome: "done", p_ai: ai, p_playbook_version: 1 });
    expect(rec.rpcs()[0]!.args).not.toHaveProperty("p_kind");
  });
});
