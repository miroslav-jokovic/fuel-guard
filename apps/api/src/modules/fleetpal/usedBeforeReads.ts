import type { SupabaseClient } from "@supabase/supabase-js";
import {
  COMEBACK_DAYS,
  USED_BEFORE_MONTHS,
  summariseUsedBefore,
  type RepairAtLocationRow,
  type StoreHistory,
} from "@silvicom/shared";
import type { Env } from "../../env.js";
import { readComponentCodes } from "./componentCodes.js";

/**
 * What each of a set of FleetPal stores has fixed for us (REPAIR-SEARCH-PLAN.md RS3, D-IRS3).
 *
 * One call to 0674's `fleetpal_repairs_at_locations` for the stores near one truck, then the VMRS codes
 * of the components it names — live, through the org's own FleetPal key and `vmrs.ts`'s cache (D-FP8:
 * codes may be held in memory and stored; descriptions never leave) — then the pure summary from
 * `@silvicom/shared`. Nothing is written.
 *
 * ── WHEN FLEETPAL CANNOT ANSWER THE CODES ────────────────────────────────────────────────────────
 * The repairs are still ours to show: which store, how many, when, what we paid. Only the SYSTEM needs
 * the codes. So a code outage returns the history with every repair under "unknown" and says so in
 * `codesUnavailable`, rather than hiding a shop we have used thirty times because a vendor endpoint
 * blinked. An org with no FleetPal key has no FleetPal repairs either; the rows are simply empty.
 */
export interface UsedBeforeAnswer {
  stores: StoreHistory[];
  /** True when the repairs are shown but their systems could not be resolved this time. */
  codesUnavailable: boolean;
}

export async function readUsedBefore(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  locationIds: readonly string[],
  now: Date = new Date(),
): Promise<UsedBeforeAnswer> {
  if (locationIds.length === 0) return { stores: [], codesUnavailable: false };
  const since = new Date(now);
  since.setUTCMonth(since.getUTCMonth() - USED_BEFORE_MONTHS);

  const { data, error } = await admin.rpc("fleetpal_repairs_at_locations", {
    p_org: orgId,
    p_location_ids: [...new Set(locationIds)],
    p_since: since.toISOString(),
    p_comeback_days: COMEBACK_DAYS,
  });
  if (error) throw new Error(`fleetpal_repairs_at_locations: ${error.message}`);
  const rows = (data ?? []) as RepairAtLocationRow[];
  if (rows.length === 0) return { stores: [], codesUnavailable: false };

  const ids = [...new Set(rows.flatMap((r) => [...r.component_ids, ...r.later_component_ids]))];
  let codes: Map<string, string | null> | null = null;
  let codesUnavailable = false;
  try {
    codes = await readComponentCodes(admin, env, orgId, ids);
  } catch {
    codesUnavailable = true;
  }
  return { stores: summariseUsedBefore(rows, (id) => codes?.get(id) ?? null), codesUnavailable };
}
