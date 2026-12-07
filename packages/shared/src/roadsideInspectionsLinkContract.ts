/**
 * The Roadside inspections page's URL (`/roadside-inspections`), ONE definition read by the page and written
 * by ⌘K's places (SIDEBAR-REDESIGN-PLAN Q-SB5; why a query string gets a contract: `fuelCostsLinkContract.ts`).
 *
 * - `units` is a comma-joined list of OUR truck and trailer ids — the roster rows the 0458 projection tied
 *   each inspected unit to (`RoadsideInspectionUnitDto.vehicleId`/`trailerId`), by VIN, plate or unit number.
 *   Not the officer's "company number": that is text as written on the report, so `?search=848` also found
 *   the inspections of 1848, the imprecision the owner reported on 2026-12-06. An inspected unit the
 *   projection could not tie to us (D-IC7) matches no unit filter, as it is nobody's as far as anybody knows.
 *   Truck and trailer ids are both uuids from different tables, so one list holds both without ambiguity.
 * - `view` absent is Needs action; a link to one unit's inspections opens All (`all`), the unit's record —
 *   Needs action would hide every inspection with nothing left to do and read as "never inspected".
 */
export const ROADSIDE_INSPECTIONS_QUERY_KEYS = { units: "units", view: "view" } as const;

/** The view that lists the whole record (`RoadsideInspectionsPage`'s `VIEWS`). */
export const ROADSIDE_INSPECTIONS_ALL_VIEW = "all";

export function roadsideInspectionsToQuery(f: { unitIds?: readonly string[] }): Record<string, string> {
  const K = ROADSIDE_INSPECTIONS_QUERY_KEYS;
  return f.unitIds?.length ? { [K.view]: ROADSIDE_INSPECTIONS_ALL_VIEW, [K.units]: f.unitIds.join(",") } : {};
}
