import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, draftRepairWorkOrderAction } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../testing/supabaseRecorder.js";
import { postgrestFixture } from "../testing/postgrestFixture.js";
import { draftRepairWorkOrderExecutor } from "./repairWorkOrderDraftExecutor.js";

/**
 * `maintenance.draft_repair_work_order` (REPAIR-WORKER-PLAN D-RW50): the declaration in the registry, and the
 * executor over `draftRepairWorkOrder` — a worker's draft, one live order per bill and per breakdown case, a
 * refusal as `failed`, and every query this carrier's. The SQL is `supabase/tests/repair-work-orders.test.mjs`'s.
 * Fixtures are invented.
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const TRUCK = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const RUN = "60000000-0000-4000-8000-00000000000a";
const CASE = "40000000-0000-4000-8000-00000000000a";
const NEW = "50000000-0000-4000-8000-00000000000a";
const LIVE = "50000000-0000-4000-8000-00000000000b";

function world(orders: Record<string, unknown>[] = [], rpc: unknown = { id: NEW, created: true, status: "awaiting_approval", version: 1 }): SupabaseRecorder {
  return createSupabaseRecorder({
    tables: { repair_work_orders: postgrestFixture(orders), fleetpal_vendor_locations: postgrestFixture([]), fleetpal_vendors: postgrestFixture([]) },
    rpc: (fn: string) => (fn === "draft_repair_work_order" ? rpc : null),
  });
}
const call = (rec: SupabaseRecorder, request: Record<string, unknown>) =>
  draftRepairWorkOrderExecutor(rec.client as never).execute({ orgId: ORG, actionId: "a-1", idempotencyKey: "run:r:1:1", request });
const fromCase = (o: Record<string, unknown> = {}) => ({
  unit: { kind: "truck", id: TRUCK },
  workPlace: "own_shop",
  jobLines: [{ componentFleetpalId: "cmp-1", description: "Replace left steer tire", amount: 412.5 }],
  estimate: 412.5,
  source: "case",
  breakdownId: CASE,
  repairPriorityClass: "EMERGENCY",
  submit: true,
  runId: RUN,
  ...o,
});
const drafts = (rec: SupabaseRecorder) => rec.rpcs().filter((r) => r.fn === "draft_repair_work_order").map((r) => r.args as Record<string, unknown>);

describe("the declaration (D-RW50)", () => {
  it("is in the registry: reversible, approval none — the draft itself waits for maintenance.approve_work_orders", () => {
    expect(ACTION_REGISTRY["maintenance.draft_repair_work_order"]).toBe(draftRepairWorkOrderAction);
    expect(draftRepairWorkOrderAction).toMatchObject({ module: "maintenance", risk: "reversible", approval: "none", idempotency: "required" });
  });

  it("offers a worker's sources only: a person's draft is refused by the contract", () => {
    expect(draftRepairWorkOrderAction.input.safeParse(fromCase()).success).toBe(true);
    expect(draftRepairWorkOrderAction.input.safeParse(fromCase({ source: "person" })).success).toBe(false);
    expect(draftRepairWorkOrderAction.input.safeParse(fromCase({ runId: undefined })).success).toBe(false);
  });
});

describe("the executor", () => {
  it("drafts as the run, passing the proposal through, and answers the new order", async () => {
    const rec = world();
    const out = await call(rec, fromCase());
    expect(out).toEqual({ kind: "succeeded", result: { repairWorkOrderId: NEW, created: true, status: "awaiting_approval", version: 1, idempotencyKey: "run:r:1:1" } });
    expect(drafts(rec)[0]).toMatchObject({
      p_org: ORG,
      p_actor: null,
      p_run: RUN,
      p_input: { source: "case", breakdown_id: CASE, repair_priority_class: "EMERGENCY", priority: null, started: null, submit: true },
    });
    expectOrgScoped(rec, ORG);
  });

  it("⚠ a second draft for the same breakdown case writes nothing and answers the live order", async () => {
    const rec = world([{ id: LIVE, org_id: ORG, breakdown_id: CASE, status: "approved", created_at: "2026-12-08T10:00:00Z" }]);
    const out = await call(rec, fromCase());
    expect(out).toEqual({ kind: "succeeded", result: { repairWorkOrderId: LIVE, created: false, status: null, version: null, idempotencyKey: "run:r:1:1" } });
    expect(drafts(rec)).toHaveLength(0);
    expectOrgScoped(rec, ORG);
  });

  it("a case whose only order was rejected or cancelled is drafted again", async () => {
    const rec = world([
      { id: LIVE, org_id: ORG, breakdown_id: CASE, status: "rejected", created_at: "2026-12-08T10:00:00Z" },
      { id: "50000000-0000-4000-8000-00000000000c", org_id: ORG, breakdown_id: CASE, status: "cancelled", created_at: "2026-12-08T11:00:00Z" },
    ]);
    const out = await call(rec, fromCase());
    expect(out).toMatchObject({ kind: "succeeded", result: { repairWorkOrderId: NEW, created: true } });
  });

  it("another carrier's order on the same case id is not this carrier's live order", async () => {
    const rec = world([{ id: LIVE, org_id: "ffffffff-0000-4000-8000-000000000000", breakdown_id: CASE, status: "draft", created_at: "2026-12-08T10:00:00Z" }]);
    expect(await call(rec, fromCase())).toMatchObject({ kind: "succeeded", result: { created: true } });
  });

  it("⚠ a second draft for the same bill is 0737's dedupe: it answers the live order with created false", async () => {
    const rec = world([], { id: LIVE, created: false });
    const out = await call(rec, fromCase({
      source: "bill",
      breakdownId: null,
      bill: { invoiceNumber: "INV-1001", invoiceDate: "2026-12-01", amount: 412.5, sha256: "a".repeat(64), documentSourceId: "30000000-0000-4000-8000-00000000000a" },
    }));
    expect(out).toEqual({ kind: "succeeded", result: { repairWorkOrderId: LIVE, created: false, status: null, version: null, idempotencyKey: "run:r:1:1" } });
  });

  it("D-RW52: a bill matched to FleetPal's open work order drafts carrying its work order and purchase order", async () => {
    const rec = world();
    await call(rec, fromCase({ fleetpalWorkOrderId: "wo-office-1", fleetpalPurchaseOrderId: "po-office-1" }));
    expect(drafts(rec)[0]!.p_input).toMatchObject({ fleetpal_work_order_id: "wo-office-1", fleetpal_purchase_order_id: "po-office-1" });
  });

  it("a draft that names no FleetPal ids sends them as null — not known (0752)", async () => {
    const rec = world();
    await call(rec, fromCase());
    expect(drafts(rec)[0]!.p_input).toMatchObject({ fleetpal_work_order_id: null, fleetpal_purchase_order_id: null });
  });

  it("a blank FleetPal id is refused by the contract before any query", async () => {
    const rec = world();
    expect(await call(rec, fromCase({ fleetpalWorkOrderId: "  " }))).toMatchObject({ kind: "failed" });
    expect(rec.rpcs()).toHaveLength(0);
  });

  it("⚠ D-RW53: a FleetPal work order already on another open 360 order is a failed draft naming duplicate", async () => {
    const rec = world([], { error: { code: "RW007", message: "duplicate: FleetPal work order wo-office-1 is already on another open 360 work order" } });
    const out = await call(rec, fromCase({ fleetpalWorkOrderId: "wo-office-1" }));
    expect(out).toEqual({
      kind: "failed",
      error: "maintenance.draft_repair_work_order: duplicate: FleetPal work order wo-office-1 is already on another open 360 work order",
    });
  });

  it("a request the contract refuses fails before any query", async () => {
    const rec = world();
    const out = await call(rec, fromCase({ priority: "URGENT" }));
    expect(out).toMatchObject({ kind: "failed" });
    expect((out as { error: string }).error).toContain("maintenance.draft_repair_work_order");
    expect(rec.rpcs()).toHaveLength(0);
  });

  it("the database's refusal is a failed action naming it — nothing was written, a retry would fail the same", async () => {
    const rec = world([], { error: { code: "RW001", message: "not_found: run x is not in organization y" } });
    const out = await call(rec, fromCase());
    expect(out).toEqual({ kind: "failed", error: "maintenance.draft_repair_work_order: not_found: Run x is not in organization y" });
  });

  it("a fault after the call may have written: unknown, never failed (D-ORC15)", async () => {
    const rec = world([], { error: { code: "XX000", message: "connection reset" } });
    expect(await call(rec, fromCase())).toMatchObject({ kind: "unknown" });
  });
});

describe("Shadow's precheck (audit W#13)", () => {
  it("answers where the draft would land — the case's live order, or a new one — without drafting", async () => {
    const shadow = (rec: SupabaseRecorder, request: Record<string, unknown>) =>
      draftRepairWorkOrderExecutor(rec.client as never).precheck!({ orgId: ORG, actionId: "shadow", idempotencyKey: "k", request });
    const held = world([{ id: LIVE, org_id: ORG, breakdown_id: CASE, status: "approved", created_at: "2026-12-08T10:00:00Z" }]);
    expect(await shadow(held, fromCase())).toEqual({ wouldStop: null, target: { outcome: "existing_order", repairWorkOrderId: LIVE, why: "same_breakdown" } });
    const fresh = world();
    expect(await shadow(fresh, fromCase())).toEqual({ wouldStop: null, target: { outcome: "new_order", repairWorkOrderId: null, submitted: "yes" } });
    expect(await shadow(fresh, fromCase({ runId: "not-a-run" }))).toMatchObject({ wouldStop: "invalid_input" });
    expect([...drafts(held), ...drafts(fresh)]).toEqual([]);
    expectOrgScoped(held, ORG);
  });
});
