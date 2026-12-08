import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { listRepairWorkOrdersToCarry, readRepairWorkOrderState } from "./playbookReads.js";

// RW-W4: the `repair_work_orders` playbook's two reads of the 360 order — its status and FleetPal id, org-scoped.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const ORDER = "00000000-0000-4000-8000-0000000000b1";
const ROW = { id: ORDER, status: "approved", version: 4, fleetpal_work_order_id: null, created_at: "2026-12-07T14:00:00.000Z" };

describe("the playbook's reads of a repair work order (RW-W4)", () => {
  it("the sweep asks for the orders waiting or approved, oldest first, in this org only", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_work_orders: [ROW] } });
    const out = await listRepairWorkOrdersToCarry(rec.client, ORG);
    expect(out).toEqual([{ id: ORDER, status: "approved", version: 4, fleetpalWorkOrderId: null, createdAt: "2026-12-07T14:00:00.000Z" }]);
    const ops = rec.queries[0]!.ops.map((o) => [o.method, ...o.args]);
    expect(ops).toContainEqual(["in", "status", ["awaiting_approval", "approved"]]);
    expect(ops).toContainEqual(["order", "created_at", { ascending: true }]);
    expectOrgScoped(rec, ORG);
  });

  it("a run's read names the order and the org, and says null for an order this org does not have", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_work_orders: [] } });
    expect(await readRepairWorkOrderState(rec.client, ORG, ORDER)).toBeNull();
    expect(rec.queries[0]!.filters()).toContainEqual({ col: "id", val: ORDER });
    expectOrgScoped(rec, ORG);
  });
});
