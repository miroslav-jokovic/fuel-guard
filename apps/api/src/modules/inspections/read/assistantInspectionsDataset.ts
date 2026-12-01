import type { SupabaseClient } from "@supabase/supabase-js";
import { DATA_CALENDAR_FIELDS, dataCalendarFields, type DataDataset, type DataRow, type RoadsideInspectionUnitDto } from "@silvicom/shared";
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
    "it for inspections per state/month/truck, clean-inspection rates, out-of-service rates by level. A blank " +
    "count is unknown, not zero. No driver: who was driving is on each inspection's page. Not the CSA scores.",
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
    driver_oos: { type: "number", description: "Driver out-of-service violations." },
    vehicle_oos: { type: "number", description: "Vehicle out-of-service violations." },
    hazmat_oos: { type: "number", description: "Hazmat out-of-service violations." },
    clean: { type: "text", description: "yes when violations = 0, no when above, empty when unknown." },
    out_of_service: { type: "text", description: "yes when any out-of-service count is above 0, no when all are 0, empty when unknown." },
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
      const oos = [r.driverOos, r.vehicleOos, r.hazmatOos];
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
        driver_oos: r.driverOos,
        vehicle_oos: r.vehicleOos,
        hazmat_oos: r.hazmatOos,
        clean: r.violations == null ? null : r.violations === 0 ? "yes" : "no",
        out_of_service: oos.some((n) => n != null && n > 0) ? "yes" : oos.every((n) => n === 0) ? "no" : null,
      };
    });
}
