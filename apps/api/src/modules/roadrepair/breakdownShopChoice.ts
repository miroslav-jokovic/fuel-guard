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
