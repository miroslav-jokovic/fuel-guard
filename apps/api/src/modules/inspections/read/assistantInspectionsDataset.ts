import type { SupabaseClient } from "@supabase/supabase-js";
import {
  DATA_CALENDAR_FIELDS,
  dataCalendarFields,
  hasOosOf,
  isCleanInspection,
  isInspectionOfKind,
  type DataDataset,
  type DataRow,
  type RoadsideInspectionUnitDto,
} from "@silvicom/shared";
import { readRoadsideInspections } from "./inspectionsList.js";

/**
 * `query_data`'s `inspections` dataset (D-AIN13, 2026-12-01): one row per FMCSA roadside inspection of ours,
 * as the Roadside inspections page lists it — so Ask 360 can answer the shapes the page's card does not:
 * inspections per state, out-of-service rate by level, clean inspections per truck, violations per month.
 *
 * ── WHY `readRoadsideInspections` ────────────────────────────────────────────────────────────────
 * It is the page's list read (and the Roadside card counts that list, D-FM7): FMCSA records still served
 * (`vanished_at` null), the report's own calendar day (never shifted by a zone), FMCSA's counts as FMCSA
 * gave them. A blank count stays empty, never 0 — a "clean" filter must not count it (the DTO's rule).
 *
 * ── THE RATES ARE THE CARD'S, BY ITS OWN PREDICATES ─────────────────────────────────────────────
 * The Roadside card's rates (`roadsideStats`) have one definition each, and the flags below are those
 * predicates, never restated: clean is `isCleanInspection` (Q-FM8 (a), owner 2026-10-19: no violation at
 * all; a count FMCSA left blank is NOT clean), and the out-of-service rates count over the inspections that
 * could find one — vehicle OOS over vehicle-level inspections, driver OOS over driver-level ones
 * (`isInspectionOfKind`, FMCSA's levels) — with `hasOosOf` saying whether one was found. So "vehicle OOS
 * rate in Texas" is `count(vehicle_oos = yes) / count(vehicle_inspection = yes)` in Texas, the card's
 * arithmetic over a filter, and the field words tell the model so. (Built first with one combined OOS flag
 * over every inspection, caught before merge: a second definition of the card's figure.)
 *
 * ── UNITS, AND WHY NO DRIVER ─────────────────────────────────────────────────────────────────────
 * `truck` and `trailer` are the officer's company numbers for the report's power unit and first trailer,
 * with `unit_matched` saying whether the projection tied the power unit to one truck of ours (D-IC7: an
 * unmatched unit is shown, never guessed). The DRIVER is not a field: who was driving is the inspection
 * page's attribution — the engine's Samsara reading under a person's or the report's decision, resolved
 * per inspection (`inspectionAttribution.ts`) — and a bulk copy of that rule here would be a second one.
 * AI-NATIVE-PLATFORM-PLAN Q-AIN13 asks for a batch read of the decided driver.
 *
 * ORG-SCOPED: `readRoadsideInspections` filters `org_id` on both of its reads.
 */
export const INSPECTIONS_DATASET: DataDataset = {
  key: "inspections",
  description:
    "Every FMCSA roadside inspection of our trucks, one row each (the Roadside inspections page): date, state, " +
    "level, location, the truck and trailer numbers the officer wrote, violations and out-of-service counts. Use " +
    "it for inspections per state/month/truck and the Roadside card's rates, filtered: clean rate = count(clean = " +
    "yes) / count(all); vehicle OOS rate = count(vehicle_oos = yes) / count(vehicle_inspection = yes); driver OOS rate " +
    "= count(driver_oos = yes) / count(driver_inspection = yes). Never one OOS rate over all inspections. No driver: " +
    "who was driving is on each inspection's page. Not the CSA scores.",
  fields: {
    date: { type: "date", description: "Inspection day on the report, YYYY-MM-DD." },
    ...DATA_CALENDAR_FIELDS,
    report_number: { type: "text", description: "FMCSA report number." },
    state: { type: "text", description: "Two-letter state of the inspection." },
    level: { type: "number", description: "Inspection level 1-6 (1 = full, 2 = walk-around, 3 = driver only)." },
    location: { type: "text", description: "Location as the officer described it." },
    truck: { type: "text", description: "The power unit's company number as the officer wrote it; empty when none." },
    unit_matched: { type: "text", description: "yes when the power unit was tied to one truck of ours, else no." },
    trailer: { type: "text", description: "The first trailer's company number; empty when none." },
    hazmat_placard: { type: "text", description: "yes, no, or empty when FMCSA left it blank." },
    violations: { type: "number", description: "Violations on the report; empty when FMCSA left it blank." },
    clean: { type: "text", description: "yes when the report has no violation at all; no otherwise, including a blank count (the Roadside card's rule)." },
    vehicle_inspection: { type: "text", description: "yes when the level examines the vehicle (1, 2, 5, 6): the vehicle OOS rate's whole." },
    driver_inspection: { type: "text", description: "yes when the level examines the driver (1, 2, 3, 6): the driver OOS rate's whole." },
    vehicle_oos: { type: "text", description: "yes when the vehicle was put out of service." },
    driver_oos: { type: "text", description: "yes when the driver was put out of service." },
    hazmat_oos: { type: "text", description: "yes when a hazmat out-of-service violation was found." },
    oos_violations: { type: "number", description: "Out-of-service violations of every kind on the report, summed; empty when FMCSA left all blank." },
  },
};

const unitOf = (units: readonly RoadsideInspectionUnitDto[], kind: RoadsideInspectionUnitDto["kind"]) => units.find((u) => u.kind === kind) ?? null;
const yesNo = (v: boolean | null | undefined): string | null => (v == null ? null : v ? "yes" : "no");

export async function readInspectionsDataset(admin: SupabaseClient, orgId: string, range: { from: string; to: string }): Promise<DataRow[]> {
  const read = await readRoadsideInspections(admin, orgId, { from: range.from, to: range.to, withUnits: true });
  if ("error" in read) throw new Error(read.error.message);
  return read
    .filter((r) => r.inspectionDate)
    .map((r) => {
      const units = r.units ?? [];
      const tractor = unitOf(units, "tractor");
      const trailer = unitOf(units, "trailer");
      const oosCounts = [r.driverOos, r.vehicleOos, r.hazmatOos];
      const flag = (b: boolean) => (b ? "yes" : "no");
      return {
        date: r.inspectionDate!,
        ...dataCalendarFields(r.inspectionDate!),
        report_number: r.reportNumber,
        state: r.reportState,
        level: r.level,
        location: r.locationDesc,
        truck: tractor?.companyNumber ?? null,
        unit_matched: tractor ? (tractor.matched ? "yes" : "no") : null,
        trailer: trailer?.companyNumber ?? null,
        hazmat_placard: yesNo(r.hazmatPlacardRequired),
        violations: r.violations,
        clean: flag(isCleanInspection(r)),
        vehicle_inspection: flag(isInspectionOfKind(r, "vehicle")),
        driver_inspection: flag(isInspectionOfKind(r, "driver")),
        vehicle_oos: flag(hasOosOf(r, "vehicle")),
        driver_oos: flag(hasOosOf(r, "driver")),
        hazmat_oos: flag(hasOosOf(r, "hazmat")),
        oos_violations: oosCounts.every((n) => n == null) ? null : oosCounts.reduce<number>((a, n) => a + (n ?? 0), 0),
      };
    });
}
