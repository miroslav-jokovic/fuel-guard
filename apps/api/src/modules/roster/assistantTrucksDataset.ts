import type { SupabaseClient } from "@supabase/supabase-js";
import { FUEL_FRESH_SECONDS, isInServiceVehicleStatus, type DataDataset, type DataRow } from "@silvicom/shared";
import { readFleetIdentities } from "./fleetIdentityReads.js";

/**
 * `query_data`'s `trucks` dataset (D-AIN14, 2026-12-07): one row per truck AS OF NOW — the Vehicles page's
 * columns, so Ask 360 can answer the questions about a truck itself rather than about its fills, loads or
 * idle days.
 *
 * ── WHY IT EXISTS ────────────────────────────────────────────────────────────────────────────────
 * On 2026-12-07 the office asked "what is fuel level for 848 currant", "what is currant level on 639" and
 * "how much gallons does truck 825 have" in production. Ask 360 called `query_data`, `fleet_now` and
 * `fuel_report` and answered with fuel PURCHASES, then "if it shows in samsara why cant you see it here".
 * The level was in the database the whole time — `vehicles.samsara_fuel_percent`, read by Samsara minutes
 * earlier (639: 89%, 848: 54%, 825: 56%) and shown in the Vehicles page's "Fuel level" column — but no
 * dataset described a truck. The 2026-11-23 question "all Internationals idling yesterday" failed for the
 * same reason: no dataset carried a truck's make.
 *
 * ── WHY THESE READS, AND WHY THIS GATE ───────────────────────────────────────────────────────────
 * The Vehicles page reads `vehicles` in the browser (`apps/web/src/composables/useVehicles.ts`), so there
 * is no API read to call; the columns below are a subset of that page's `VEHICLE_COLS`, shown as the page
 * shows them (tank "0" is "Set tank" there, empty here). Names and the fuel pair come from
 * `readFleetIdentities`, the roster's one place the two fuel columns become one fact (`toFuel`) and a
 * driver becomes a display name. Gated by the Vehicles page (`fleet.vehicles`, `equipment` view) in
 * `ASSISTANT_DATASETS`, the page these columns are on.
 *
 * NOT here, on purpose: where the truck is and whether it is moving. That is the live map's board, gated
 * by `dispatch` (`fleet_now`), and a second copy behind the equipment gate would hand positions to a role
 * the map refuses.
 *
 * ── GALLONS ──────────────────────────────────────────────────────────────────────────────────────
 * `fuel_gallons_est` = level × the tank the page shows, only where a tank is entered. It is an estimate
 * (one sensor, the tank as typed) and the field says so; with no tank there is no number, never a guess
 * (production 2026-12-07: 825 and 848 carry tank 0).
 *
 * ORG-SCOPED: both reads filter `org_id` themselves (the service role bypasses RLS).
 */
export const TRUCKS_DATASET: DataDataset = {
  key: "trucks",
  description:
    "One row per truck AS OF NOW (the period is ignored), the Vehicles page's columns: make, model, year, status, " +
    "driver, the tank's current fuel level from the truck's own sensor and when it was read, tank size, estimated " +
    "gallons in the tank, odometer, APU, annual inspection, registration and next PM. Use it for 'fuel level on 639', " +
    "'which trucks are under 25% fuel', 'how many Freightliners do we run', 'which trucks have no APU'. Filter on " +
    "truck to answer about one truck. Say when the fuel was read (fuel_minutes_old); a reading older than " +
    `${FUEL_FRESH_SECONDS / 60} minutes is not live. NOT for location or moving/parked: use fleet_now. NOT for fuel ` +
    "bought: use fuel_fills or fuel_report.",
  fields: {
    truck: { type: "text", description: "Truck unit number, e.g. 748." },
    make: { type: "text", description: "Make, e.g. Freightliner, International." },
    model: { type: "text", description: "Model, e.g. Cascadia, LT." },
    year: { type: "number", description: "Model year." },
    vin: { type: "text", description: "VIN." },
    plate: { type: "text", description: "Licence plate." },
    status: { type: "text", description: "Roster status (active, maintenance, out_of_service, ordered, retired …)." },
    in_service: { type: "text", description: "yes when the carrier operates the truck now (shop included); no for ordered or retired. Most questions mean yes." },
    winding_down: { type: "text", description: "yes when McLeod says the truck is being sold or retired while still in service." },
    fleet: { type: "text", description: "McLeod home fleet code (who owns the truck)." },
    ownership: { type: "text", description: "Company or owner-operator, as recorded." },
    fuel_type: { type: "text", description: "diesel, gasoline …" },
    driver: { type: "text", description: "Assigned driver's full name; empty when none." },
    co_driver: { type: "text", description: "Team's second driver; empty when none." },
    fuel_percent: { type: "number", description: "Tank level 0-100 from the truck's sensor (Samsara); empty when the truck never reported one." },
    fuel_read_at: { type: "text", description: "When the sensor read that level, ISO time (UTC)." },
    fuel_minutes_old: { type: "number", description: "Minutes since that reading." },
    tank_gallons: { type: "number", description: "Tank size as entered on the Vehicles page; empty when not entered." },
    fuel_gallons_est: { type: "number", description: "Estimated gallons in the tank = fuel_percent × tank_gallons; empty when either is missing." },
    odometer: { type: "number", description: "Odometer, miles; empty when unknown." },
    apu: { type: "text", description: "yes, no or unknown: has an auxiliary power unit." },
    optimized_idle: { type: "text", description: "yes, no or unknown: has optimized idle." },
    annual_inspection_expires: { type: "date", description: "Day the DOT annual inspection expires, YYYY-MM-DD." },
    registration_expires: { type: "date", description: "Day the registration expires, YYYY-MM-DD." },
    next_pm_due: { type: "date", description: "Day the next preventive maintenance is due, YYYY-MM-DD." },
    next_pm_due_odometer: { type: "number", description: "Odometer the next PM is due at, miles." },
    next_pm: { type: "text", description: "The next PM's verdict as the Vehicles page shows it (ok, due, overdue or unknown)." },
  },
};

type VehicleExtras = {
  id: string;
  make: string | null;
  model: string | null;
  year: number | null;
  vin: string | null;
  plate: string | null;
  fuel_type: string | null;
  tank_capacity_gal: number | string | null;
  has_apu: boolean | null;
  has_optimized_idle: boolean | null;
  registration_expires_at: string | null;
  ownership_type: string | null;
  next_pm_due_at: string | null;
  next_pm_due_odometer: number | string | null;
  next_pm_verdict: string | null;
};

const yesNo = (v: boolean | null): string => (v == null ? "unknown" : v ? "yes" : "no");
/** `numeric` columns arrive as strings (PostgREST); 0 is the column default, not a value. */
const positive = (v: number | string | null): number | null => (Number(v) > 0 ? Number(v) : null);
const day = (v: string | null): string | null => (v ? v.slice(0, 10) : null);

export async function readTrucksDataset(admin: SupabaseClient, orgId: string, now: Date = new Date()): Promise<DataRow[]> {
  const [{ byVehicleId }, extras] = await Promise.all([
    readFleetIdentities(admin, orgId),
    admin
      .from("vehicles")
      .select(
        "id, make, model, year, vin, plate, fuel_type, tank_capacity_gal, has_apu, has_optimized_idle, registration_expires_at, " +
          "ownership_type, next_pm_due_at, next_pm_due_odometer, next_pm_verdict",
      )
      .eq("org_id", orgId)
      .limit(1000),
  ]);
  if (extras.error) throw new Error(extras.error.message);
  const out: DataRow[] = [];
  for (const x of (extras.data ?? []) as unknown as VehicleExtras[]) {
    const id = byVehicleId.get(x.id);
    if (!id) continue;
    const tank = positive(x.tank_capacity_gal);
    const fuel = id.fuel;
    out.push({
      truck: id.unitNumber,
      make: x.make?.trim() || null,
      model: x.model?.trim() || null,
      year: x.year ?? null,
      vin: x.vin?.trim() || null,
      plate: x.plate?.trim() || null,
      status: id.status,
      in_service: isInServiceVehicleStatus(id.status) ? "yes" : "no",
      winding_down: id.windingDown ? "yes" : "no",
      fleet: id.fleetCode,
      ownership: x.ownership_type,
      fuel_type: x.fuel_type,
      driver: id.driver?.name ?? null,
      co_driver: id.coDriver?.name ?? null,
      fuel_percent: fuel ? fuel.percent : null,
      fuel_read_at: fuel ? fuel.at : null,
      fuel_minutes_old: fuel ? Math.max(0, Math.round((now.getTime() - Date.parse(fuel.at)) / 60_000)) : null,
      tank_gallons: tank,
      fuel_gallons_est: fuel && tank ? Math.round((fuel.percent / 100) * tank) : null,
      odometer: id.odometerMiles,
      apu: yesNo(x.has_apu),
      optimized_idle: yesNo(x.has_optimized_idle),
      annual_inspection_expires: day(id.annualInspectionExpiresOn),
      registration_expires: day(x.registration_expires_at),
      next_pm_due: day(x.next_pm_due_at),
      next_pm_due_odometer: positive(x.next_pm_due_odometer),
      next_pm: x.next_pm_verdict,
    });
  }
  return out;
}
