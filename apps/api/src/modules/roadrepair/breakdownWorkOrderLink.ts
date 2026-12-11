import type { SupabaseClient } from "@supabase/supabase-js";
import { BREAKDOWN_ERRORS, type BreakdownSummary } from "@silvicom/shared";
import type { BreakdownFailure } from "./breakdowns.js";

/** What the link answers: the case as it now is, and whether this call wrote the event (false = already linked). */
export interface BreakdownWorkOrderLinked {
  id: string;
  status: BreakdownSummary["status"];
  version: number;
  linked: boolean;
}

/**
 * RW-R4 (D-RW78; BLACK Q8 (a), board orders-v 11): a person approved a 360 work order drafted for this breakdown — lane
 * W's approve route records it on the case (0772 `link_breakdown_repair_work_order`). The case's status does not move
 * and no FleetPal id is stored; its version does, which starts the road worker's next run, and that run may send the
 * driver (0772's `send_breakdown_driver_as_policy` checks the approval itself).
 *
 * No version is taken: the approval already happened elsewhere, and a concurrent act on the case must not leave it
 * unrecorded. A retried approve answers `linked: false` and writes nothing. Refusals — no person (BD004), an order that
 * is not this org's or not this case's (BD001), a closed case (BD003) — come back as answers; anything else throws.
 */
export async function linkRepairWorkOrder(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  breakdownId: string,
  repairWorkOrderId: string,
): Promise<BreakdownWorkOrderLinked | BreakdownFailure> {
  const { data, error } = await admin.rpc("link_breakdown_repair_work_order", {
    p_org: orgId, p_actor: actorId, p_id: breakdownId, p_repair_work_order: repairWorkOrderId,
  });
  if (error) {
    const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
    if (known) return known;
    throw new Error(`link_breakdown_repair_work_order failed: ${error.message ?? "no answer"}`);
  }
  return data as BreakdownWorkOrderLinked;
}
