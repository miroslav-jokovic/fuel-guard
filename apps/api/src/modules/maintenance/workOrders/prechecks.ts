/**
 * What a worker's draft or bill attach WOULD meet at the door, read without writing (audit W#13, MAIN's rulings
 * 2026-12-09). The ops runner asks an executor's `precheck` in Shadow (D-ORC110) and records the answer on the
 * `would_act` step: `wouldStop` is the refusal `on` would have met, and `target` is where the act would have landed
 * (D-ORC118). Before this, both executors had no precheck, so Shadow recorded every draft and attach as going
 * through — a store refusal, a FleetPal work order already on another order, a bill that sends its order back for a
 * second approval were never counted before a worker was switched on.
 *
 * ── THE SAME RULES AS THE DOOR, READ IN THE SAME ORDER ───────────────────────────────────────────────
 * Draft (`draftRepairWorkOrder`, 0752 `draft_repair_work_order`): a breakdown's live order takes the draft; then
 * the store (`checkRepairStore`, the same function the door calls); then a bill already on a live order takes it
 * (0737's unique index); then a FleetPal work order already on another live order is refused (0752 RW007).
 * Attach (`attachRepairBill`, 0737 `bill_attached`): the order must be this org's and open; the same bill is a
 * no-op; another bill is refused; a bill on another live order is refused (RW007); a bill above the approved amount
 * sends the order back (Q-RW13, 0% tolerance).
 *
 * The door stays the authority: what the SQL checks beyond these (an estimate's cents, a breakdown of this org) is
 * input the schema and the playbook already hold, and a race between this read and `on`'s write is the door's to
 * settle. Every query filters `org_id` itself — the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { repairWorkOrderDraftSchema, type RepairWorkOrderBill, type RepairWorkOrderDraftInput, type RepairWorkOrderStatus } from "@silvicom/shared";
import { BILL_ATTACHABLE_STATUSES } from "./billMatchReads.js";
import { LIVE_STATUSES, checkRepairStore } from "./repairWorkOrders.js";

/** The runner's Shadow answer (ops `OpsShadowAnswer`), restated here because maintenance does not import ops. */
export interface RepairPrecheck {
  wouldStop: string | null;
  target: Readonly<Record<string, string | null>>;
}

async function liveOrderWith(admin: SupabaseClient, orgId: string, column: string, value: string, notId?: string): Promise<string | null> {
  let q = admin.from("repair_work_orders").select("id").eq("org_id", orgId).eq(column, value).in("status", LIVE_STATUSES);
  if (notId) q = q.neq("id", notId);
  const { data, error } = await q.order("created_at", { ascending: true }).limit(1);
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  return (data as Array<{ id: string }> | null)?.[0]?.id ?? null;
}

/** Where a worker's draft would land, or the refusal it would meet. Parsed as the door parses it (defaults included). */
export async function precheckRepairDraft(
  admin: SupabaseClient,
  orgId: string,
  input: RepairWorkOrderDraftInput,
  readStores?: Parameters<typeof checkRepairStore>[3],
): Promise<RepairPrecheck> {
  const parsed = repairWorkOrderDraftSchema.safeParse(input);
  if (!parsed.success) return { wouldStop: "invalid_input", target: { outcome: "refused", repairWorkOrderId: null } };
  const d = parsed.data;
  const landsOn = (id: string, why: string): RepairPrecheck => ({ wouldStop: null, target: { outcome: "existing_order", repairWorkOrderId: id, why } });
  if (d.breakdownId) {
    const live = await liveOrderWith(admin, orgId, "breakdown_id", d.breakdownId);
    if (live) return landsOn(live, "same_breakdown");
  }
  const store = await checkRepairStore(admin, orgId, d.fleetpalVendorLocationId, readStores);
  if (store) return { wouldStop: `store_refused: ${store.message}`, target: { outcome: "refused", repairWorkOrderId: null } };
  if (d.bill) {
    const live = await liveOrderWith(admin, orgId, "bill_sha256", d.bill.sha256);
    if (live) return landsOn(live, "same_bill");
  }
  if (d.fleetpalWorkOrderId) {
    const other = await liveOrderWith(admin, orgId, "fleetpal_work_order_id", d.fleetpalWorkOrderId);
    if (other) return { wouldStop: "duplicate_fleetpal_work_order", target: { outcome: "refused", repairWorkOrderId: other } };
  }
  return { wouldStop: null, target: { outcome: "new_order", repairWorkOrderId: null, submitted: d.submit ? "yes" : "no" } };
}

/** What attaching this bill to this order would do, or the refusal it would meet. */
export async function precheckRepairBillAttach(admin: SupabaseClient, orgId: string, id: string, bill: RepairWorkOrderBill): Promise<RepairPrecheck> {
  const { data, error } = await admin
    .from("repair_work_orders")
    .select("id, status, bill_sha256, approved_amount")
    .eq("org_id", orgId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw new Error(`read repair_work_orders: ${error.message}`);
  const target = (outcome: string, extra: Record<string, string | null> = {}) => ({ outcome, repairWorkOrderId: id, ...extra });
  if (!data) return { wouldStop: "not_found", target: target("refused") };
  const row = data as { status: RepairWorkOrderStatus; bill_sha256: string | null; approved_amount: number | string | null };
  if (!(BILL_ATTACHABLE_STATUSES as readonly string[]).includes(row.status)) return { wouldStop: `order_${row.status}`, target: target("refused") };
  if (row.bill_sha256 === bill.sha256) return { wouldStop: null, target: target("already_attached") };
  if (row.bill_sha256) return { wouldStop: "carries_another_bill", target: target("refused") };
  const other = await liveOrderWith(admin, orgId, "bill_sha256", bill.sha256, id);
  if (other) return { wouldStop: "bill_on_another_order", target: target("refused", { otherRepairWorkOrderId: other }) };
  const approved = row.approved_amount == null ? null : Number(row.approved_amount);
  // Q-RW13, 0% tolerance: a bill above what was approved sends the order back to its approver. That is the act
  // working, not a refusal, so it is the outcome Shadow counts, never a `wouldStop`.
  const sentBack = approved !== null && bill.amount > approved;
  return {
    wouldStop: null,
    target: target(sentBack ? "sent_back_for_approval" : "attached", { billAmount: bill.amount.toFixed(2), approvedAmount: approved === null ? null : approved.toFixed(2) }),
  };
}
