import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";
import { listRepairOrdersForBillMatch } from "./billMatchReads.js";

// D-RW53 + audit W#9: lane B's matcher reads a unit's OPEN orders at one FleetPal store. Fixtures invented.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const OTHER_ORG = "00000000-0000-4000-8000-0000000000a2";
const TRUCK = "00000000-0000-4000-8000-0000000000f1";
const TRAILER = "00000000-0000-4000-8000-0000000000f2";
const STORE = "vl-1";

const row = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  org_id: ORG,
  unit_kind: "truck",
  vehicle_id: TRUCK,
  trailer_id: null,
  work_place: "vendor",
  fleetpal_vendor_location_id: STORE,
  status: "approved",
  version: 2,
  approved_at: "2026-12-08T15:00:00+00:00",
  approved_amount: "412.50",
  created_at: "2026-12-08T14:00:00+00:00",
  bill_sha256: null,
  fleetpal_work_order_id: null,
  fleetpal_purchase_order_id: null,
  job_lines: [{ component_fleetpal_id: "cmp-1", description: "Replace air dryer" }, { description: "Road call" }],
  ...o,
});

describe("a unit's orders a bill can be attached to (D-RW53)", () => {
  it("answers this truck's open orders at this store only, drafts and waiting ones included, in the matcher's words", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        repair_work_orders: postgrestFixture([
          row("o-1"),
          row("o-2", { status: "in_fleetpal", fleetpal_work_order_id: "wo-1", fleetpal_purchase_order_id: "po-1", bill_sha256: "a".repeat(64) }),
          row("o-3", { status: "awaiting_approval", approved_at: null, approved_amount: null }),
          row("o-4", { status: "completed" }),
          row("o-8", { status: "draft", approved_at: null, approved_amount: null }),
          row("o-9", { status: "rejected" }),
          row("o-10", { status: "cancelled" }),
          row("o-5", { fleetpal_vendor_location_id: "vl-2" }),
          row("o-6", { unit_kind: "trailer", vehicle_id: null, trailer_id: TRAILER }),
          row("o-7", { org_id: OTHER_ORG }),
        ]),
      },
    });
    const out = await listRepairOrdersForBillMatch(rec.client, ORG, { kind: "truck", id: TRUCK }, STORE);
    expect(out.map((o) => o.id).sort()).toEqual(["o-1", "o-2", "o-3", "o-8"]);
    expect(out.find((o) => o.id === "o-1")).toEqual({
      id: "o-1",
      status: "approved",
      version: 2,
      approvedAt: "2026-12-08T15:00:00+00:00",
      approvedAmount: 412.5,
      billSha256: null,
      fleetpalWorkOrderId: null,
      fleetpalPurchaseOrderId: null,
      jobLineComponents: ["cmp-1", null],
    });
    // Never approved: nothing to compare a bill with, so null — never 0, which would read as "anything is over".
    expect(out.find((o) => o.id === "o-8")).toMatchObject({ status: "draft", approvedAt: null, approvedAmount: null });
    expectOrgScoped(rec, ORG);
  });

  it("asks for a trailer by its trailer id, oldest draft first, never more than the limit", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_work_orders: [] } });
    await listRepairOrdersForBillMatch(rec.client, ORG, { kind: "trailer", id: TRAILER }, STORE);
    const ops = rec.queries[0]!.ops.map((o) => [o.method, ...o.args]);
    expect(ops).toContainEqual(["eq", "trailer_id", TRAILER]);
    expect(ops).toContainEqual(["eq", "work_place", "vendor"]);
    expect(ops).toContainEqual(["in", "status", ["draft", "awaiting_approval", "approved", "in_fleetpal"]]);
    expect(ops).toContainEqual(["order", "created_at", { ascending: true }]);
    expect(ops).toContainEqual(["limit", 50]);
    expectOrgScoped(rec, ORG);
  });
});
