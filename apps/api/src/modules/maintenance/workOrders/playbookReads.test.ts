import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";
import { listRepairWorkOrdersToCarry, readRepairWorkOrderState } from "./playbookReads.js";

// RW-W4 + D-RW63: the `repair_work_orders` playbook's two reads of the 360 order — its status and what FleetPal
// already holds of it (`fleetpalMissing`'s input), org-scoped. Fixtures are invented.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const id = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const LINE = { component_fleetpal_id: "cmp-1", description: "Replace air dryer" };

const row = (n: number, o: Record<string, unknown> = {}) => ({
  id: id(n),
  org_id: ORG,
  status: "approved",
  version: 4,
  work_place: "vendor",
  job_lines: [LINE, LINE],
  bill_sha256: null,
  fleetpal_work_order_id: null,
  fleetpal_purchase_order_id: null,
  fleetpal_invoice_id: null,
  fleetpal_job_ids: {},
  created_at: `2026-12-07T14:${String(n).padStart(2, "0")}:00.000Z`,
  updated_at: `2026-12-08T14:${String(n).padStart(2, "0")}:00.000Z`,
  ...o,
});
/** In FleetPal with every job line and the store's purchase order recorded, and no bill yet: nothing missing. */
const held = { status: "in_fleetpal", fleetpal_work_order_id: "wo-1", fleetpal_purchase_order_id: "po-1", fleetpal_job_ids: { "0": "j-1", "1": "j-2" } };

describe("the playbook's reads of a repair work order (RW-W4, D-RW63)", () => {
  it("reads what FleetPal holds of an order as fleetpalMissing's input", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_work_orders: postgrestFixture([row(1, { ...held, bill_sha256: "a".repeat(64), fleetpal_job_ids: { "0": "j-1", "1": 7 } })]) } });
    expect(await readRepairWorkOrderState(rec.client, ORG, id(1))).toEqual({
      id: id(1),
      status: "in_fleetpal",
      version: 4,
      workPlace: "vendor",
      jobLineCount: 2,
      hasBill: true,
      // A job id that is not text is not a FleetPal id: the line still counts as missing.
      fleetpal: { workOrderId: "wo-1", purchaseOrderId: "po-1", invoiceId: null, jobIds: { "0": "j-1" } },
      createdAt: "2026-12-07T14:01:00.000Z",
    });
    expectOrgScoped(rec, ORG);
  });

  it("the sweep carries the orders waiting or approved, and only the in-FleetPal ones FleetPal still lacks something for", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        repair_work_orders: postgrestFixture([
          row(1, { status: "awaiting_approval" }),
          row(2),
          row(3, held), // nothing missing: not swept
          row(4, { ...held, bill_sha256: "b".repeat(64) }), // a bill came: invoice, file and completion missing
          row(5, { ...held, fleetpal_job_ids: { "0": "j-1" } }), // a run stopped after the first job line
          row(6, { ...held, status: "completed", bill_sha256: "c".repeat(64) }),
          row(7, { ...held, bill_sha256: "d".repeat(64), org_id: OTHER }),
        ]),
      },
    });
    const out = await listRepairWorkOrdersToCarry(rec.client, ORG);
    expect(out.map((o) => o.id)).toEqual([id(1), id(2), id(5), id(4)]);
    const [waiting, inFleetpal] = rec.queries.map((q) => q.ops.map((o) => [o.method, ...o.args]));
    expect(waiting).toContainEqual(["in", "status", ["awaiting_approval", "approved"]]);
    expect(waiting).toContainEqual(["order", "created_at", { ascending: true }]);
    expect(inFleetpal).toContainEqual(["eq", "status", "in_fleetpal"]);
    expect(inFleetpal).toContainEqual(["order", "updated_at", { ascending: false }]);
    expectOrgScoped(rec, ORG);
  });

  it("a run's read names the order and the org, and says null for an order this org does not have", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_work_orders: postgrestFixture([row(1, { org_id: OTHER })]) } });
    expect(await readRepairWorkOrderState(rec.client, ORG, id(1))).toBeNull();
    expect(rec.queries[0]!.filters()).toContainEqual({ col: "id", val: id(1) });
    expectOrgScoped(rec, ORG);
  });
});
