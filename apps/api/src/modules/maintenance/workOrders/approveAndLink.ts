import type { SupabaseClient } from "@supabase/supabase-js";
import { isBreakdownFailure, linkRepairWorkOrder } from "../../roadrepair/index.js";
import { approveRepairWorkOrder, isRepairWorkOrderRefusal, type RepairWorkOrderRefusal } from "./repairWorkOrders.js";

/**
 * Approving a 360 work order that was drafted for a breakdown also records the approval on that case (REPAIR-WORKER-
 * PLAN D-RW78; MAIN's answer (a) to lane W's Q8, board orders-v 10–12). The case is roadrepair's, so this goes through
 * its own export, `linkRepairWorkOrder` over 0772's `link_breakdown_repair_work_order` (PR 3297): the case's status
 * does not move, its version does, and that starts the road worker's next run, which may send the driver.
 *
 * ── THE APPROVAL STANDS ON ITS OWN ───────────────────────────────────────────────────────────────────
 * 0737's door has committed the approval before the link is tried, so a refused or failed link never turns the
 * approver's answer into an error: the order IS approved, and lane F's executor opens it in FleetPal either way. A
 * refusal (the case was closed meanwhile, BD003) is the right outcome to leave; a fault is logged so it can be found.
 * What happened is returned as `breakdownLinked` for the route's audit row:
 *   - `null`  — the order names no breakdown, and nothing is written (the D-RW78 test);
 *   - `true`  — the link was written now; `false` — it was already there (a retried approve), or it was refused or failed.
 *
 * The order's breakdown is read back from the order itself, org-filtered (the service role bypasses RLS), never
 * taken from the browser.
 */
export async function approveRepairWorkOrderAndLink(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  id: string,
  version: number,
): Promise<({ id: string; status: string; version: number } & { breakdownLinked: boolean | null }) | RepairWorkOrderRefusal> {
  const out = await approveRepairWorkOrder(admin, orgId, userId, id, version);
  if (isRepairWorkOrderRefusal(out)) return out;

  const { data, error } = await admin.from("repair_work_orders").select("breakdown_id").eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) {
    console.warn(`[repair-work-orders] approved ${id} but could not read its breakdown for org ${orgId}: ${error.message}`);
    return { ...out, breakdownLinked: false };
  }
  const breakdownId = (data as { breakdown_id: string | null } | null)?.breakdown_id ?? null;
  if (!breakdownId) return { ...out, breakdownLinked: null };

  try {
    const link = await linkRepairWorkOrder(admin, orgId, userId, breakdownId, id);
    if (isBreakdownFailure(link)) {
      console.warn(`[repair-work-orders] approved ${id}; breakdown ${breakdownId} refused the link: ${link.code}`);
      return { ...out, breakdownLinked: false };
    }
    return { ...out, breakdownLinked: link.linked };
  } catch (e) {
    console.warn(`[repair-work-orders] approved ${id}; linking breakdown ${breakdownId} failed: ${e instanceof Error ? e.message : String(e)}`);
    return { ...out, breakdownLinked: false };
  }
}
