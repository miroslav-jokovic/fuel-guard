import type { SupabaseClient } from "@supabase/supabase-js";
import { readFleetDispatchers, type DispatchLinks } from "../mcleod/index.js";

/**
 * Who approves the placards a driver's scanned BOL proposed for this load (LOAD-WIZARD-PLAN Q-LW1, ruled by the
 * owner 2026-12-03: "the dispatcher related to the truck, the driver and the load"; a person chosen in Settings
 * later, D-LW15).
 *
 * The dispatcher is McLeod's, through the two links the office confirms (DISPATCH-BOARD-PLAN D-DB3,
 * `mcleod/dispatchLinks.ts`): the load's own dispatcher (`loads.dispatcher_external_id`) first — that is the person
 * the board names for this load — else the dispatcher of the truck's McLeod fleet (`vehicles.mcleod_fleet_code`), the
 * board's "my fleet". Each resolves to a user only through `tms_dispatchers.user_id`; a dispatcher nobody has
 * linked to a login approves nothing, and the HazmatGuard reviewers stay the approvers.
 *
 * Read at request time and stored nowhere: a load handed to another dispatcher moves its approval with it, and a
 * stored approver would be a second answer to "who runs this load" the day it changed (CLAUDE.md, deriving beats
 * restating).
 */
export function placardApproverOf(
  load: { dispatcher_external_id: string | null },
  truckFleetCode: string | null,
  links: Pick<DispatchLinks, "fleets" | "dispatchers">,
): string | null {
  const userOf = (externalId: string | null | undefined): string | null => {
    if (!externalId) return null;
    const d = links.dispatchers.find((x) => x.id.toLowerCase() === externalId.toLowerCase());
    return d && d.isActive && !d.isSystem ? d.userId : null;
  };
  const fromLoad = userOf(load.dispatcher_external_id);
  if (fromLoad) return fromLoad;
  const fleet = truckFleetCode ? links.fleets.find((f) => f.code === truckFleetCode) : undefined;
  return userOf(fleet?.dispatcherId);
}

export async function placardApproverFor(admin: SupabaseClient, orgId: string, loadId: string): Promise<string | null> {
  const { data: load, error } = await admin
    .from("loads").select("dispatcher_external_id, vehicle_id").eq("org_id", orgId).eq("id", loadId).maybeSingle();
  if (error) throw new Error(`loads: ${error.message}`);
  const l = load as { dispatcher_external_id: string | null; vehicle_id: string | null } | null;
  if (!l) return null;
  let fleetCode: string | null = null;
  if (l.vehicle_id) {
    const { data: v, error: vErr } = await admin
      .from("vehicles").select("mcleod_fleet_code").eq("org_id", orgId).eq("id", l.vehicle_id).maybeSingle();
    if (vErr) throw new Error(`vehicles: ${vErr.message}`);
    fleetCode = (v as { mcleod_fleet_code: string | null } | null)?.mcleod_fleet_code ?? null;
  }
  return placardApproverOf(l, fleetCode, await readFleetDispatchers(admin, orgId));
}
