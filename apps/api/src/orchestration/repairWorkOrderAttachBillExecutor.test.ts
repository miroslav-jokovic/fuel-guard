import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, attachRepairBillAction } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../testing/supabaseRecorder.js";
import { postgrestFixture } from "../testing/postgrestFixture.js";
import { attachRepairBillExecutor } from "./repairWorkOrderAttachBillExecutor.js";

/**
 * `maintenance.attach_repair_bill` (REPAIR-WORKER-PLAN D-RW53): the declaration in the registry, and the executor
 * over `attachRepairBill` — the run's `bill_attached` act, idempotent on the bill's SHA-256, a refusal as `failed`, and
 * every query this carrier's. The SQL (an over-amount bill back to approval, RW007) is the matrix's. Fixtures invented.
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER_ORG = "ffffffff-0000-4000-8000-000000000000";
const ORDER = "50000000-0000-4000-8000-00000000000a";
const RUN = "60000000-0000-4000-8000-00000000000a";
const SHA = "a".repeat(64);
const BILL = { invoiceNumber: "INV-1001", invoiceDate: "2026-12-01", amount: 412.5, sha256: SHA, documentSourceId: "30000000-0000-4000-8000-00000000000a" };

const order = (o: Record<string, unknown> = {}) => ({ id: ORDER, org_id: ORG, status: "approved", version: 3, bill_sha256: null, ...o });

function world(orders: Record<string, unknown>[], act: unknown | unknown[] = { id: ORDER, status: "approved", version: 4 }): SupabaseRecorder {
  const answers = Array.isArray(act) ? [...act] : null;
  return createSupabaseRecorder({
    tables: { repair_work_orders: postgrestFixture(orders) },
    rpc: (fn: string) => (fn === "act_on_repair_work_order" ? (answers ? answers.shift() : act) : null),
  });
}
const call = (rec: SupabaseRecorder, request: Record<string, unknown>) =>
  attachRepairBillExecutor(rec.client as never).execute({ orgId: ORG, actionId: "a-1", idempotencyKey: "run:r:1:2", request });
const acts = (rec: SupabaseRecorder) => rec.rpcs().filter((r) => r.fn === "act_on_repair_work_order").map((r) => r.args as Record<string, unknown>);
const request = (o: Record<string, unknown> = {}) => ({ repairWorkOrderId: ORDER, bill: BILL, runId: RUN, ...o });

describe("the declaration (D-RW53)", () => {
  it("is in the registry: reversible, approval none — the act itself sends an over-amount bill back for approval", () => {
    expect(ACTION_REGISTRY["maintenance.attach_repair_bill"]).toBe(attachRepairBillAction);
    expect(attachRepairBillAction).toMatchObject({ module: "maintenance", risk: "reversible", approval: "none", idempotency: "required" });
  });

  it("needs the order, the whole bill and the run", () => {
    expect(attachRepairBillAction.input.safeParse(request()).success).toBe(true);
    expect(attachRepairBillAction.input.safeParse(request({ runId: undefined })).success).toBe(false);
    expect(attachRepairBillAction.input.safeParse(request({ bill: { ...BILL, sha256: "nope" } })).success).toBe(false);
  });
});

describe("the executor", () => {
  it("attaches as the run, at the order's version now, and answers the order after the act", async () => {
    const rec = world([order()]);
    const out = await call(rec, request());
    expect(out).toEqual({ kind: "succeeded", result: { repairWorkOrderId: ORDER, attached: true, status: "approved", version: 4, idempotencyKey: "run:r:1:2" } });
    expect(acts(rec)[0]).toEqual({
      p_org: ORG,
      p_actor: null,
      p_run: RUN,
      p_id: ORDER,
      p_version: 3,
      p_action: "bill_attached",
      p_payload: { invoice_number: "INV-1001", invoice_date: "2026-12-01", amount: 412.5, sha256: SHA, document_source_id: BILL.documentSourceId },
    });
    expectOrgScoped(rec, ORG);
  });

  it("a bill above what was approved answers awaiting_approval — the act sent it back (Q-RW13)", async () => {
    const rec = world([order()], { id: ORDER, status: "awaiting_approval", version: 4 });
    expect(await call(rec, request())).toMatchObject({ kind: "succeeded", result: { attached: true, status: "awaiting_approval" } });
  });

  it("⚠ the same bill again writes nothing and succeeds with attached false — a retry is not a fault", async () => {
    const rec = world([order({ bill_sha256: SHA, status: "in_fleetpal", version: 6 })]);
    const out = await call(rec, request());
    expect(out).toEqual({ kind: "succeeded", result: { repairWorkOrderId: ORDER, attached: false, status: "in_fleetpal", version: 6, idempotencyKey: "run:r:1:2" } });
    expect(acts(rec)).toHaveLength(0);
  });

  it("an order that carries a different bill: the act's refusal is a failed action", async () => {
    const rec = world([order({ bill_sha256: "b".repeat(64) })], { error: { code: "RW003", message: "invalid_action: work order x already carries a bill" } });
    expect(await call(rec, request())).toEqual({ kind: "failed", error: "maintenance.attach_repair_bill: not_allowed: Work order x already carries a bill" });
  });

  it("a bill already on another open order is a failed action naming duplicate (RW007)", async () => {
    const rec = world([order()], { error: { code: "RW007", message: "duplicate: this bill is already on another open work order" } });
    expect(await call(rec, request())).toMatchObject({ kind: "failed", error: expect.stringContaining(": duplicate: ") });
  });

  it("⚠ another carrier's order is not found, and nothing is acted on", async () => {
    const rec = world([order({ org_id: OTHER_ORG })]);
    expect(await call(rec, request())).toEqual({ kind: "failed", error: "maintenance.attach_repair_bill: not_found: Work order not found" });
    expect(acts(rec)).toHaveLength(0);
  });

  it("a stale version is read again and tried once more", async () => {
    const rec = world([order()], [{ error: { code: "RW002", message: "conflict: stale" } }, { id: ORDER, status: "approved", version: 5 }]);
    expect(await call(rec, request())).toMatchObject({ kind: "succeeded", result: { attached: true, version: 5 } });
    expect(acts(rec)).toHaveLength(2);
  });

  it("a fault after the call may have written: unknown, never failed (D-ORC15)", async () => {
    const rec = world([order()], { error: { code: "XX000", message: "connection reset" } });
    expect(await call(rec, request())).toMatchObject({ kind: "unknown" });
  });
});

describe("Shadow's precheck (audit W#13)", () => {
  it("answers what the attach would do without calling the act, and refuses a malformed request by name", async () => {
    const rec = world([order({ approved_amount: "400.00" })]);
    const ex = attachRepairBillExecutor(rec.client as never);
    const shadow = (request: Record<string, unknown>) => ex.precheck!({ orgId: ORG, actionId: "shadow", idempotencyKey: "k", request });
    expect(await shadow(request())).toMatchObject({ wouldStop: null, target: { outcome: "sent_back_for_approval", repairWorkOrderId: ORDER } });
    expect(await shadow(request({ bill: { ...BILL, sha256: "nope" } }))).toMatchObject({ wouldStop: "invalid_input" });
    expect(acts(rec)).toEqual([]);
    expectOrgScoped(rec, ORG);
  });
});
