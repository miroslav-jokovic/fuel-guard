import type { SupabaseClient } from "@supabase/supabase-js";
import { driverMessageCategory, type DriverMessageCategory } from "@silvicom/shared";
import { driverMessageOptOuts } from "../communicationsOptOuts.js";

/**
 * The one opt-out check both driver actions run before they send (ORC-M4, D-ORC37): the message's category
 * (its template key's namespace) if the driver has opted out of it, else null. An uncategorised message
 * (no key, or a key outside the case categories) reads nothing and is never held here.
 *
 * `ledgerKey`: when the caller's replay is found only by its ledger row (the app message), a message already
 * recorded is a replay and passes — it went out before the opt-out, and the runner must hear `replayed`.
 */
export async function optedOutOf(
  admin: SupabaseClient,
  orgId: string,
  driverId: string,
  templateKey: string | null,
  ledgerKey: string | null,
): Promise<DriverMessageCategory | null> {
  const category = driverMessageCategory(templateKey);
  if (!category) return null;
  if (ledgerKey) {
    const { data, error } = await admin.from("communications").select("id").eq("org_id", orgId).eq("dedup_key", ledgerKey).maybeSingle();
    if (error) throw new Error(`communications: ${error.message}`);
    if (data) return null;
  }
  return (await driverMessageOptOuts(admin, orgId, [driverId])).get(driverId)?.has(category) ? category : null;
}
