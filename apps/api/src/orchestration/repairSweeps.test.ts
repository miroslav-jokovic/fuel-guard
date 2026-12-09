import { describe, expect, it } from "vitest";
import { createOpsMemoryStore } from "../testing/opsMemoryStore.js";
import { createSupabaseRecorder, expectOrgScoped } from "../testing/supabaseRecorder.js";
import { repairBillOrgsOn, sweepRepairs } from "./repairSweeps.js";

// RW-F1w (D-RW51): the five-minute repair sweep starts one run per 360 repair work order waiting or approved, and
// decides nothing — the runner's mode gates every action. Invented ids (the repository is public).
const ORG = "00000000-0000-4000-8000-0000000000a1";
const T0 = new Date("2026-12-09T15:00:00Z");
const row = (id: string, status: string) => ({ id, org_id: ORG, status, version: 2, fleetpal_work_order_id: null, created_at: "2026-12-09T14:00:00.000Z" });

describe("sweepRepairs (RW-F1w)", () => {
  it("starts one run per order waiting or approved, reads only this org's orders, and never starts a second", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_work_orders: [row("rwo-1", "awaiting_approval"), row("rwo-2", "approved")] } });
    const store = createOpsMemoryStore(() => T0, ORG);
    expect(await sweepRepairs(rec.client, store, ORG)).toEqual({ workOrderRuns: 2 });
    expect(store.runs.map((r) => [r.playbook_key, r.subject_kind, r.subject_id]).sort()).toEqual([
      ["repair_work_orders", "repair_work_order", "rwo-1"],
      ["repair_work_orders", "repair_work_order", "rwo-2"],
    ]);
    expect(await sweepRepairs(rec.client, store, ORG)).toEqual({ workOrderRuns: 0 });
    expectOrgScoped(rec, ORG);
  });

  it("a failed read is logged and reported as null, never thrown into the next org", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_work_orders: { data: null, error: { message: "boom" } } } });
    const store = createOpsMemoryStore(() => T0, ORG);
    expect(await sweepRepairs(rec.client, store, ORG)).toEqual({ workOrderRuns: null });
    expect(store.runs).toEqual([]);
  });
});

describe("repairBillOrgsOn (RW-B4w, D-RW18)", () => {
  it("moves bills for an org in Shadow (no settings row) and for one switched on, never for one switched off", async () => {
    const store = createOpsMemoryStore(() => T0, ORG);
    const rec = createSupabaseRecorder();
    store.switches.playbookMode = null;
    expect(await repairBillOrgsOn(rec.client, store, async () => [ORG])).toEqual([ORG]);
    store.switches.playbookMode = "act";
    expect(await repairBillOrgsOn(rec.client, store, async () => [ORG])).toEqual([ORG]);
    store.switches.playbookMode = "off";
    expect(await repairBillOrgsOn(rec.client, store, async () => [ORG])).toEqual([]);
  });

  it("moves nothing when the org's cap is off or the global kill switch is on, as the runner cancels", async () => {
    const store = createOpsMemoryStore(() => T0, ORG);
    const rec = createSupabaseRecorder();
    store.switches.orgCap = "off";
    expect(await repairBillOrgsOn(rec.client, store, async () => [ORG])).toEqual([]);
    store.switches.orgCap = null;
    store.switches.globalDisabled = true;
    expect(await repairBillOrgsOn(rec.client, store, async () => [ORG])).toEqual([]);
  });
});
