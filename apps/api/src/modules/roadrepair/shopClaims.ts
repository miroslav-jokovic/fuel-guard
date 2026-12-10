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

/**
 * Puts an Overture place into the org's repair shops through 0763's `adopt_overture_place`, once per (org, place),
 * from the serving release only (REPAIR-SEARCH-PLAN §7.4; audit ruling Q3). `actorId` is null when a policy adopts
 * (the road worker choosing an open-map candidate, RW-R4) — 0673 lets a builder-made row carry no person. RS003 is a
 * place outside the serving release or an id nobody loaded: the org keeps only what the open map says now.
 */
export type ShopAdoptOutcome =
  | { ok: true; id: string; created: boolean }
  | { ok: false; status: number; code: string; message: string };

export async function adoptOverturePlace(
  admin: SupabaseClient,
  orgId: string,
  actorId: string | null,
  overtureId: string,
): Promise<ShopAdoptOutcome> {
  const { data, error } = await admin.rpc("adopt_overture_place", { p_org: orgId, p_actor: actorId, p_overture_id: overtureId });
  if (error?.code === "RS003") return { ok: false, status: 404, code: "not_found", message: "That place is not on the current open map" };
  if (error) throw new Error(`Overture place could not be adopted: ${error.message}`);
  const r = data as { id?: unknown; created?: unknown } | null;
  if (typeof r?.id !== "string" || typeof r.created !== "boolean") throw new Error("adopt_overture_place answered without an id");
  return { ok: true, id: r.id, created: r.created };
}
