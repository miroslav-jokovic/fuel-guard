import type { SupabaseClient } from "@supabase/supabase-js";
import { BREAKDOWN_ERRORS, type BreakdownSummary } from "@silvicom/shared";
import type { BreakdownFailure } from "./breakdowns.js";

/**
 * RW-R4 (D-RW77): the road worker chooses a shop on an open case, as `policy` for run `runId`, at the version the run
 * decided on (0772 `choose_breakdown_shop_as_policy`). 0772 checks the run, the version, that no signal arrived after
 * the run started, that the case is open with no person searching or calling, and that the shop is this org's,
 * unblocked, unarchived and with a FleetPal store. Refusals are answers; anything else is a fault and throws.
 */
export async function chooseBreakdownShopAsPolicy(
  admin: SupabaseClient,
  orgId: string,
  policy: string,
  runId: string,
  breakdownId: string,
  version: number,
  shopId: string,
  why: string | null,
): Promise<{ id: string; status: BreakdownSummary["status"]; version: number } | BreakdownFailure> {
  const { data, error } = await admin.rpc("choose_breakdown_shop_as_policy", {
    p_org: orgId, p_policy: policy, p_run: runId, p_id: breakdownId, p_version: version, p_shop: shopId, p_why: why,
  });
  if (error) {
    const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
    if (known) return known;
    throw new Error(`choose_breakdown_shop_as_policy failed: ${error.message ?? "no answer"}`);
  }
  return data as { id: string; status: BreakdownSummary["status"]; version: number };
}

/**
 * RW-R4 (D-RW78): the road worker records the driver sent (0772 `send_breakdown_driver_as_policy`). 0772 checks the run,
 * the version, that the case is `shop_chosen`, and that a person approved a 360 order for this case at the chosen
 * shop's FleetPal store. Refusals are answers; anything else is a fault and throws.
 */
export async function sendBreakdownDriverAsPolicy(
  admin: SupabaseClient,
  orgId: string,
  policy: string,
  runId: string,
  breakdownId: string,
  version: number,
): Promise<{ id: string; status: BreakdownSummary["status"]; version: number; repairWorkOrderId: string } | BreakdownFailure> {
  const { data, error } = await admin.rpc("send_breakdown_driver_as_policy", { p_org: orgId, p_policy: policy, p_run: runId, p_id: breakdownId, p_version: version });
  if (error) {
    const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
    if (known) return known;
    throw new Error(`send_breakdown_driver_as_policy failed: ${error.message ?? "no answer"}`);
  }
  return data as { id: string; status: BreakdownSummary["status"]; version: number; repairWorkOrderId: string };
}

/**
 * RW-R4 (D-RW78): the chosen shop as the driver is told it — name, address in one line, phone — from our own
 * `repair_shops` row, org-scoped (the service role bypasses RLS). Null when the org holds no such shop.
 */
export async function readRepairShopPlace(
  admin: SupabaseClient,
  orgId: string,
  shopId: string,
): Promise<{ shopId: string; name: string; where: string; phoneE164: string | null } | null> {
  const { data, error } = await admin
    .from("repair_shops")
    .select("id, display_name, street, city, region, zip, phone_e164")
    .eq("org_id", orgId)
    .eq("id", shopId)
    .maybeSingle();
  if (error) throw new Error(`repair_shops read failed: ${error.message}`);
  if (!data) return null;
  const r = data as { id: string; display_name: string; street: string | null; city: string | null; region: string | null; zip: string | null; phone_e164: string | null };
  const place = [r.street, r.city, [r.region, r.zip].filter(Boolean).join(" ")].filter((x) => x && x.trim()).join(", ");
  return { shopId: r.id, name: r.display_name, where: place ? `${r.display_name}, ${place}` : r.display_name, phoneE164: r.phone_e164 };
}

/**
 * RW-R5 slice 1: the road worker closes a case `repaired_in_shop` once a 360 order drafted for it is completed (0774
 * `close_breakdown_on_completed_order_as_policy`). 0774 checks the run, the version, that the case went to a shop, and
 * that the order is this case's and completed. Refusals are answers; anything else is a fault and throws.
 */
export async function closeBreakdownOnCompletionAsPolicy(
  admin: SupabaseClient,
  orgId: string,
  policy: string,
  runId: string,
  breakdownId: string,
  version: number,
  repairWorkOrderId: string,
): Promise<{ id: string; status: BreakdownSummary["status"]; version: number; closeReason: string } | BreakdownFailure> {
  const { data, error } = await admin.rpc("close_breakdown_on_completed_order_as_policy", {
    p_org: orgId, p_policy: policy, p_run: runId, p_id: breakdownId, p_version: version, p_repair_work_order: repairWorkOrderId,
  });
  if (error) {
    const known = error.code ? BREAKDOWN_ERRORS[error.code] : undefined;
    if (known) return known;
    throw new Error(`close_breakdown_on_completed_order_as_policy failed: ${error.message ?? "no answer"}`);
  }
  return data as { id: string; status: BreakdownSummary["status"]; version: number; closeReason: string };
}
