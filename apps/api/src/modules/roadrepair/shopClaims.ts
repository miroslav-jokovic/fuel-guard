import type { SupabaseClient } from "@supabase/supabase-js";
import { shopClaimRows, type ShopClaimsRequest } from "@silvicom/shared";

/**
 * Records what a person learned about a repair shop (REPAIR-SEARCH-PLAN §7.4, RS7; audit ruling Q3, 2026-12-09).
 * The rows go through 0673's `record_repair_shop_claims`, which takes the tenant and the person as parameters and
 * refuses a shop outside the org (RS002); the CHECKs on `repair_shop_claims` hold the rest. Append-only: a
 * correction is the next call's claim.
 */
export type ShopClaimsOutcome =
  | { ok: true; written: number }
  | { ok: false; status: number; code: string; message: string };

export async function recordShopClaims(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  shopId: string,
  req: ShopClaimsRequest,
  now: Date = new Date(),
): Promise<ShopClaimsOutcome> {
  const built = shopClaimRows(shopId, req, now);
  if (!built.ok) return { ok: false, status: 422, code: "observed_in_future", message: "A claim cannot be observed in the future" };
  const { data, error } = await admin.rpc("record_repair_shop_claims", { p_org: orgId, p_actor: actorId, p_rows: built.rows });
  if (error?.code === "RS002") return { ok: false, status: 404, code: "not_found", message: "Repair shop not found" };
  if (error) throw new Error(`repair shop claims could not be recorded: ${error.message}`);
  return { ok: true, written: Number(data ?? 0) };
}
