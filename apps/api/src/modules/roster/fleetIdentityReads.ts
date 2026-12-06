/**
 * The roster's read interface for "which truck is this, and who is on it" (LIVE-MAP-PLAN.md LM6).
 *
 * `vehicles` and `drivers` are `layer=core`, `module=roster`. Unlike a raw table they are not sealed
 * by `check-table-access.mjs`, so the live map COULD select from them directly — and that is exactly
 * why this exists instead. D-ARC3 gives every table one owning module, and a reader that reaches past
 * an owner because no gate happens to stop it is the shape this repo's register calls a workaround:
 * locally cheap, visible only in aggregate, and the reason `drivers` was once touched from 54 files.
 *
 * Narrow by construction. It answers the map's question — unit number and the assigned driver's
 * display name — and nothing else. Anything wider belongs to the roster's own surfaces.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { chunks } from "@silvicom/shared";

export interface FleetIdentity {
  vehicleId: string;
  unitNumber: string;
  status: string | null;
  driver: { id: string; name: string } | null;
  /**
   * The second seat of a team: `vehicles.co_driver_id` (0475), kept beside `assigned_driver_id` by the
   * Samsara sync's slower pass, so the two seats come from one pairing. Read for the Dispatch Board's
   * notes drawer, which holds both seats' notes (UNIT-NOTES-PLAN D-UN12, Q-UN5). Production on
   * 2026-11-12: 4 trucks carry one, and none disagrees with the open load's McLeod co-driver.
   */
  coDriver: { id: string; name: string } | null;
  /**
   * The tank and when the vendor read it, or null when this truck has never reported one
   * (`Q-LM20`, the live map's item 8).
   *
   * It is on the ROSTER's interface because `vehicles` is the roster's table — the same reason
   * `unitNumber` and `status` come through here rather than the live map selecting two more columns
   * off a table it does not own (D-ARC3, and the file header above).
   */
  fuel: { percent: number; at: string } | null;
  /**
   * The truck's McLeod home fleet code ('VINNIEV'), verbatim, or null — who OWNS the truck, which the
   * dispatch board scopes "my fleet" by (DISPATCH-BOARD-PLAN D-DB1). Written by mcleod's roster sweep
   * through `recordVehicleFleetCodes`; read here for the reason `unitNumber` is.
   */
  fleetCode: string | null;
  /**
   * The TMS is winding this truck down — sold and awaiting pickup, or retiring — while it is still in
   * service (DISPATCH-BOARD-PLAN D-DB11, 0462). False when the TMS says otherwise OR has not reported
   * yet: until a sweep records it, every truck is shown as it was before the fact existed.
   */
  windingDown: boolean;
  /**
   * The §396.17 annual's expiry on our record (`YYYY-MM-DD`), and the odometer in miles — what the
   * dispatch board judges the annual and the oil change by (DISPATCH-BOARD-V2-PLAN D-DBV5). Read here
   * for the reason `unitNumber` is: `vehicles` is this module's table.
   */
  annualInspectionExpiresOn: string | null;
  odometerMiles: number | null;
}

const PAGE_CAP = 1000;

type VehicleRow = {
  id: string;
  unit_number: string | null;
  status: string | null;
  assigned_driver_id: string | null;
  co_driver_id: string | null;
  /** `numeric(5,1)` (migration 0138), so PostgREST sends it as a STRING — see `toFuel`. */
  samsara_fuel_percent: number | string | null;
  samsara_fuel_at: string | null;
  mcleod_fleet_code: string | null;
  winding_down: boolean | null;
  dot_annual_inspection_expires_at: string | null;
  /** `numeric`, so a STRING on the wire — `toFuel`'s reason. Zero is the column's default, not a reading. */
  current_odometer: number | string | null;
};
type DriverRow = { id: string; first_name: string | null; last_name: string | null };

/**
 * A driver's display name from the parts the roster stores.
 *
 * Falls back to whichever half exists rather than rendering "null null" or an empty string — a truck
 * whose driver has one recorded name is a data problem for the roster page to fix, not a reason for
 * the map to show a blank where a person should be.
 */
function displayName(d: DriverRow): string {
  const name = [d.first_name, d.last_name].filter((p) => typeof p === "string" && p.trim()).join(" ");
  return name.trim() || UNNAMED_DRIVER;
}
/** The placeholder above, exported so a reader that must not say it aloud (the idling call's greeting) can refuse it. */
export const UNNAMED_DRIVER = "Unnamed driver";

/**
 * The fuel pair, or null — the ONE place the vendor's two columns become one fact.
 *
 * ⚠ THE `Number(...)` IS LOAD-BEARING AND NOT DEFENSIVE. `samsara_fuel_percent` is
 * `numeric(5,1)` (migration 0138) and PostgREST serialises `numeric` as a JSON **string** to keep
 * arbitrary precision — production answers `"100.0"` and `"3.0"`, verified against the live database
 * on 2026-09-17. Passed through untouched it would reach a browser as `"68.0"`, where it would
 * render as "68.0%" and compare as a string. `samsaraStatsFeed.ts` already carries its own `num()`
 * for the same column and the same reason.
 *
 * ⚠ BOTH HALVES OR NEITHER. A percent with no reading time cannot be aged, and an unaged percent is
 * precisely what `Q-LM20` refuses to put on the board; a time with no percent describes nothing. On
 * production neither mismatch exists — 207 rows carry both and 65 carry neither, 2026-09-17 — so
 * this is the case the data does not have yet rather than one it has, and it is written down rather
 * than left to `undefined` leaking through the contract.
 */
function toFuel(v: VehicleRow): FleetIdentity["fuel"] {
  if (v.samsara_fuel_percent == null || !v.samsara_fuel_at) return null;
  const percent = Number(v.samsara_fuel_percent);
  if (!Number.isFinite(percent)) return null;
  return { percent, at: v.samsara_fuel_at };
}

/**
 * Identity for every vehicle in an org, keyed by vehicle id.
 *
 * Org-scoped on BOTH reads: `admin` is the service role and bypasses RLS, so these filters are the
 * only tenant boundary. The drivers read is filtered by org as well as by id — an id list alone would
 * be scoped by accident, and only for as long as the ids happened to be right.
 */
export async function readFleetIdentities(
  admin: SupabaseClient,
  orgId: string,
): Promise<{ byVehicleId: Map<string, FleetIdentity>; truncated: boolean }> {
  const { data: vData, error: vErr } = await admin
    .from("vehicles")
    .select(
      "id, unit_number, status, assigned_driver_id, co_driver_id, samsara_fuel_percent, samsara_fuel_at, mcleod_fleet_code, winding_down, " +
        "dot_annual_inspection_expires_at, current_odometer",
    )
    .eq("org_id", orgId)
    .limit(PAGE_CAP);
  if (vErr) throw new Error(vErr.message);
  const vehicles = (vData ?? []) as unknown as VehicleRow[];

  const driverIds = [...new Set(vehicles.flatMap((v) => [v.assigned_driver_id, v.co_driver_id]).filter((id): id is string => !!id))];
  const drivers = new Map<string, DriverRow>();
  if (driverIds.length > 0) {
    const { data: dData, error: dErr } = await admin
      .from("drivers")
      .select("id, first_name, last_name")
      .eq("org_id", orgId)
      .in("id", driverIds)
      .limit(PAGE_CAP);
    if (dErr) throw new Error(dErr.message);
    for (const d of (dData ?? []) as unknown as DriverRow[]) drivers.set(d.id, d);
  }

  const byVehicleId = new Map<string, FleetIdentity>();
  for (const v of vehicles) {
    const d = v.assigned_driver_id ? drivers.get(v.assigned_driver_id) : undefined;
    const co = v.co_driver_id ? drivers.get(v.co_driver_id) : undefined;
    byVehicleId.set(v.id, {
      vehicleId: v.id,
      // A vehicle with no unit number is a roster defect, not a truck to hide: the map shows it with
      // a placeholder so somebody can see there is a truck and go fix the row.
      unitNumber: v.unit_number?.trim() || "—",
      status: v.status,
      driver: d ? { id: d.id, name: displayName(d) } : null,
      coDriver: co ? { id: co.id, name: displayName(co) } : null,
      fuel: toFuel(v),
      fleetCode: v.mcleod_fleet_code?.trim() || null,
      windingDown: v.winding_down === true,
      annualInspectionExpiresOn: v.dot_annual_inspection_expires_at,
      odometerMiles: Number(v.current_odometer) > 0 ? Number(v.current_odometer) : null,
    });
  }
  return { byVehicleId, truncated: vehicles.length >= PAGE_CAP };
}

/**
 * The annual's expiry for the trailers named (DISPATCH-BOARD-V2-PLAN D-DBV5) — the board's trailer is
 * the current load's, so it asks for those and no others. Org-scoped: the ids alone would be scoped by
 * accident (`readFleetIdentities`' rule).
 */
export async function readTrailerAnnualInspections(
  admin: SupabaseClient,
  orgId: string,
  trailerIds: readonly string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const ids of chunks([...new Set(trailerIds)])) {
    const { data, error } = await admin
      .from("trailers")
      .select("id, dot_annual_inspection_expires_at")
      .eq("org_id", orgId)
      .in("id", ids)
      .limit(PAGE_CAP);
    if (error) throw new Error(error.message);
    for (const t of (data ?? []) as { id: string; dot_annual_inspection_expires_at: string | null }[]) out.set(t.id, t.dot_annual_inspection_expires_at);
  }
  return out;
}
