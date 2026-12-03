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
    await store.runsForSources(ORG, "idling", "idle_episode", ["e1"], "2026-12-03T00:00:00Z");
    await store.recentActs(ORG, "idling", ["would_act"], "2026-12-03T00:00:00Z");
    expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
  });

  it("the switches read the playbook's row and the org cap row together", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        ops_global_switch: [{ disabled: false }],
        ops_playbook_settings: [
          { playbook_key: "idling", mode: "act", pilot_vehicle_ids: ["v1"], holdout_vehicle_ids: [], limits: { perOrgPerDay: 5 } },
          { playbook_key: "*", mode: "confirm", pilot_vehicle_ids: [], holdout_vehicle_ids: [], limits: null },
        ],
      },
    });
    expect(await supabaseOpsStore(rec.client).readSwitches(ORG, "idling")).toEqual({
      globalDisabled: false, playbookMode: "act", orgCap: "confirm", pilotVehicleIds: ["v1"], holdoutVehicleIds: [], pilotAll: false, limits: { perOrgPerDay: 5 },
    });
  });

  it.each([
    ["the row is missing", { data: [] }],
    ["the read errors (0700 not applied yet)", { data: null, error: { message: 'relation "ops_global_switch" does not exist' } }],
    ["the switch is on", { data: [{ disabled: true }] }],
  ])("global switch reads DISABLED when %s", async (_why, fixture) => {
    const rec = createSupabaseRecorder({ tables: { ops_global_switch: fixture } });
    expect((await supabaseOpsStore(rec.client).readSwitches(ORG, "idling")).globalDisabled).toBe(true);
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
});
