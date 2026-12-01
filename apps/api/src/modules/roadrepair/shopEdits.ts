import type { SupabaseClient } from "@supabase/supabase-js";
import type { ShopEdit } from "@silvicom/shared";
import { writeAudit } from "../../lib/audit.js";
import type { WriteResult } from "./breakdowns.js";

/**
 * A person's corrections to a repair shop (REPAIR-SEARCH-PLAN.md §5.2 rung 6, §6.4): drop a pin on the
 * right lot, mark a shop preferred, block one with a reason, unblock it.
 *
 * These are the three things the nightly builder never touches (0673's `sync_repair_shops_from_fleetpal`
 * keeps a staff pin, `preferred` and `blocked`), so they are a person's to change and each is audited with
 * who and why. A preferred shop cannot also be blocked (0673's CHECK): blocking clears preferred, and
 * preferring a blocked shop is refused rather than silently unblocking it.
 */
export async function editShop(
  admin: SupabaseClient,
  orgId: string,
  actorId: string,
  shopId: string,
  edit: ShopEdit,
): Promise<WriteResult<{ id: string }>> {
  const { data: shop, error: readError } = await admin
    .from("repair_shops")
    .select("id, display_name, blocked, lat, lng, location_source")
    .eq("org_id", orgId)
    .eq("id", shopId)
    .maybeSingle();
  if (readError) throw new Error(`repair_shops: ${readError.message}`);
  if (!shop) return { ok: false, status: 404, code: "not_found", message: "That shop is not in your organisation." };
  const held = shop as { id: string; display_name: string; blocked: boolean; lat: number | null; lng: number | null; location_source: string | null };

  let patch: Record<string, unknown>;
  let meta: Record<string, unknown>;
  switch (edit.edit) {
    case "pin":
      patch = { lat: edit.lat, lng: edit.lng, location_precision: "exact", location_source: "staff", located_at: new Date().toISOString() };
      meta = { from: held.lat == null ? null : { lat: held.lat, lng: held.lng, source: held.location_source }, to: { lat: edit.lat, lng: edit.lng } };
      break;
    case "preferred":
      if (edit.preferred && held.blocked) {
        return { ok: false, status: 422, code: "blocked", message: "This shop is blocked. Unblock it before marking it preferred." };
      }
      patch = { preferred: edit.preferred };
      meta = { preferred: edit.preferred };
      break;
    case "block":
      patch = { blocked: true, blocked_reason: edit.reason, preferred: false };
      meta = { reason: edit.reason };
      break;
    case "unblock":
      patch = { blocked: false, blocked_reason: null };
      meta = {};
      break;
  }

  const { error } = await admin.from("repair_shops").update(patch).eq("org_id", orgId).eq("id", shopId);
  if (error) throw new Error(`repair_shops: ${error.message}`);
  await writeAudit(admin, {
    orgId,
    actorId,
    action: `repair_shop.${edit.edit}`,
    entity: "repair_shop",
    entityId: shopId,
    meta: { shop: held.display_name, ...meta },
  });
  return { ok: true, data: { id: shopId } };
}
