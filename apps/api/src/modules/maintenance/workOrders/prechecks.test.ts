import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";
import { precheckRepairBillAttach, precheckRepairDraft } from "./prechecks.js";
import type { RepairVendorLocation } from "../../fleetpal/index.js";

// Audit W#13: what a worker's draft or bill attach would meet at the door, read without writing. Fixtures invented.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const OTHER_ORG = "00000000-0000-4000-8000-0000000000a2";
const TRUCK = "00000000-0000-4000-8000-0000000000f1";
const CASE = "00000000-0000-4000-8000-0000000000c1";
const DOC = "00000000-0000-4000-8000-0000000000d1";
const SHA = "b".repeat(64);
const bill = (amount = 300) => ({ invoiceNumber: "INV-1", invoiceDate: "2026-12-08", amount, sha256: SHA, documentSourceId: DOC });

const order = (id: string, o: Record<string, unknown> = {}) => ({
  id,
  org_id: ORG,
  status: "approved",
  breakdown_id: null,
  bill_sha256: null,
  fleetpal_work_order_id: null,
  approved_amount: "412.50",
  created_at: "2026-12-08T14:00:00+00:00",
  ...o,
});

const store = (fleetpalId: string, archivedAt: string | null = null): RepairVendorLocation => ({
  fleetpalId, vendorName: "Shop", name: null, phone: null, street: null, city: null, state: null, zip: null, archivedAt,
});
const stores = async () => [store("vl-1"), store("vl-old", "2026-11-01T00:00:00Z")];
const recorder = (rows: Record<string, unknown>[]) => createSupabaseRecorder({ tables: { repair_work_orders: postgrestFixture(rows) } });
const draft = (o: Record<string, unknown> = {}) => ({ unit: { kind: "truck" as const, id: TRUCK }, source: "bill" as const, bill: bill(), ...o });

describe("a worker's draft, asked in Shadow (audit W#13)", () => {
  it("a new order when nothing live holds its case, bill or FleetPal work order", async () => {
    const rec = recorder([order("o-9", { org_id: OTHER_ORG, bill_sha256: SHA })]);
    expect(await precheckRepairDraft(rec.client, ORG, draft({ workPlace: "vendor", fleetpalVendorLocationId: "vl-1" }), stores)).toEqual({
      wouldStop: null,
      target: { outcome: "new_order", repairWorkOrderId: null, submitted: "no" },
    });
    expectOrgScoped(rec, ORG);
  });

  it("lands on the case's live order, and on the bill's — never a released one", async () => {
    const rec = recorder([
      order("o-old", { breakdown_id: CASE, status: "cancelled" }),
      order("o-case", { breakdown_id: CASE, status: "awaiting_approval" }),
      order("o-bill", { bill_sha256: SHA }),
    ]);
    expect(await precheckRepairDraft(rec.client, ORG, draft({ source: "case", breakdownId: CASE }), stores)).toMatchObject({
      wouldStop: null,
      target: { outcome: "existing_order", repairWorkOrderId: "o-case", why: "same_breakdown" },
    });
    expect(await precheckRepairDraft(rec.client, ORG, draft(), stores)).toMatchObject({
      target: { outcome: "existing_order", repairWorkOrderId: "o-bill", why: "same_bill" },
    });
    expectOrgScoped(rec, ORG);
  });

  it("names the refusals the door would give: a store not ours or archived, a FleetPal work order on another order", async () => {
    const rec = recorder([order("o-fp", { fleetpal_work_order_id: "wo-7" })]);
    expect((await precheckRepairDraft(rec.client, ORG, draft({ workPlace: "vendor", fleetpalVendorLocationId: "vl-x" }), stores)).wouldStop).toMatch(/^store_refused: /);
    expect((await precheckRepairDraft(rec.client, ORG, draft({ workPlace: "vendor", fleetpalVendorLocationId: "vl-old" }), stores)).wouldStop).toMatch(/archived/);
    expect(await precheckRepairDraft(rec.client, ORG, draft({ fleetpalWorkOrderId: "wo-7" }), stores)).toEqual({
      wouldStop: "duplicate_fleetpal_work_order",
      target: { outcome: "refused", repairWorkOrderId: "o-fp" },
    });
    expect((await precheckRepairDraft(rec.client, ORG, { unit: { kind: "truck", id: "nope" }, source: "bill" } as never, stores)).wouldStop).toBe("invalid_input");
  });

  it("writes nothing", async () => {
    const rec = recorder([]);
    await precheckRepairDraft(rec.client, ORG, draft({ source: "case", breakdownId: CASE, fleetpalWorkOrderId: "wo-1" }), stores);
    expect(rec.rpcs()).toEqual([]);
    expect(rec.queries.every((q) => q.ops.every((o) => !["insert", "update", "upsert", "delete"].includes(o.method)))).toBe(true);
  });
});

describe("a worker's bill attach, asked in Shadow (audit W#13)", () => {
  it("attached at or under the approved amount; sent back above it (Q-RW13, 0%); attached on an order never approved", async () => {
    const rec = recorder([order("o-1"), order("o-2", { status: "draft", approved_amount: null })]);
    expect(await precheckRepairBillAttach(rec.client, ORG, "o-1", bill(412.5))).toEqual({
      wouldStop: null,
      target: { outcome: "attached", repairWorkOrderId: "o-1", billAmount: "412.50", approvedAmount: "412.50" },
    });
    expect((await precheckRepairBillAttach(rec.client, ORG, "o-1", bill(412.51))).target.outcome).toBe("sent_back_for_approval");
    expect(await precheckRepairBillAttach(rec.client, ORG, "o-2", bill(9999))).toMatchObject({ wouldStop: null, target: { outcome: "attached", approvedAmount: null } });
    expectOrgScoped(rec, ORG);
  });

  it("the same bill again is already there; the door's refusals are named", async () => {
    const rec = recorder([
      order("o-same", { bill_sha256: SHA }),
      order("o-other-bill", { bill_sha256: "c".repeat(64) }),
      order("o-done", { status: "completed" }),
      order("o-free"),
      order("o-x", { org_id: OTHER_ORG }),
    ]);
    expect((await precheckRepairBillAttach(rec.client, ORG, "o-same", bill())).target.outcome).toBe("already_attached");
    expect((await precheckRepairBillAttach(rec.client, ORG, "o-other-bill", bill())).wouldStop).toBe("carries_another_bill");
    expect((await precheckRepairBillAttach(rec.client, ORG, "o-done", bill())).wouldStop).toBe("order_completed");
    expect(await precheckRepairBillAttach(rec.client, ORG, "o-free", bill())).toEqual({
      wouldStop: "bill_on_another_order",
      target: { outcome: "refused", repairWorkOrderId: "o-free", otherRepairWorkOrderId: "o-same" },
    });
    expect((await precheckRepairBillAttach(rec.client, ORG, "o-x", bill())).wouldStop).toBe("not_found");
    expect(rec.rpcs()).toEqual([]);
    expectOrgScoped(rec, ORG);
  });
});
