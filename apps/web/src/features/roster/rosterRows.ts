import { sortRows, type SortState } from "@silvicom/ui";
import {
  FILE_FILTERS,
  compareDqUrgency,
  fileChip,
  matchesDqFilters,
  matchesFileFilter,
  type DqRosterColumnKey,
  type Driver,
  type DriverOverviewRow,
  type FileFilterKind,
  type HomeTimeFilter,
  type HomeTimeState,
  HOME_TIME_FILTERS,
  DRIVERS_EMAIL_TO_FIX,
  driverEmailProblem,
  matchesDriverSearch,
  matchesHomeTimeFilter,
  DRIVER_CONSENT_FILTERS,
  driverConsentRank,
  matchesDriverConsentFilter,
  type DriverConsentFilter,
  type DriverConsentProgress,
} from "@silvicom/shared";

/**
 * The roster's rows: which drivers pass the toolbar, how many would pass each File word, and in what
 * order (DQ-INTO-DRIVERS-PLAN DD1). Pure, so the three answers are tested together, and out of
 * `DriversPage.vue`, which stood at 399 lines against a 500-line budget with DD2 still to come.
 *
 * ── WHY THE COUNTS AND THE FILTER ARE ONE FUNCTION (D-DQ18) ─────────────────────────────────────
 * "Expired (4)" is a promise: choose it and four rows appear. So a count is computed by the very
 * predicate the list applies, with every OTHER control as it is set — search, status, archived, seat,
 * due — and only the File word varied. Counted over the whole fleet instead, the number would be
 * right on an empty toolbar and wrong the moment anything else was set.
 */
export interface RosterRowFilters {
  term: string;
  status: string;
  showArchived: boolean;
  /** "none" = only drivers no vehicle seats. */
  seat: string;
  seated: ReadonlySet<string>;
  /** The trucks each driver sits in (`unitsByDriver`) — what the Vehicles column shows, so search finds it. */
  units: ReadonlyMap<string, readonly string[]>;
  file: string;
  due: string;
  req: string;
  /** `?home=` (D-HT23) and each driver's live home-time state; a driver absent from the map has none. */
  home: string;
  homeStates: ReadonlyMap<string, HomeTimeState>;
  /** `?email=fix` (D-ORC116): only drivers whose email is missing or looks cut off — the shared rule, not a copy. */
  email: string;
  /**
   * `?consent=` (ORC-CN4) and each driver's consent progress, empty for a reader outside the consent sections, whose
   * filter is then always "" — so the predicate never hides a row on a read it could not make.
   */
  consent: string;
  consentOf: ReadonlyMap<string, DriverConsentProgress>;
}

/** Everything but the File word: the half of the predicate the counts hold still. */
function matchesExceptFile(
  d: Driver,
  overview: ReadonlyMap<string, DriverOverviewRow>,
  f: RosterRowFilters,
): boolean {
  if (Boolean(d.archived_at) !== f.showArchived) return false;
  if (f.status && d.status !== f.status) return false;
  if (f.seat === "none" && f.seated.has(d.id)) return false;
  if (f.email === DRIVERS_EMAIL_TO_FIX && !driverEmailProblem(d.email, d.email_source)) return false;
  if (f.consent && !matchesDriverConsentFilter(f.consentOf.get(d.id) ?? null, f.consent)) return false;
  if (f.home && !matchesHomeTimeFilter(f.homeStates.get(d.id) ?? null, f.home)) return false;
  if (f.due || f.req) {
    const row = overview.get(d.id);
    if (!row || !matchesDqFilters(row, { due: f.due, req: f.req })) return false;
  }
  // HOME-TIME-VISIBILITY-PLAN D-HT22: the truck is searched as a unit, and a phone only by its digits.
  // The substring search this replaces found a truck's own driver for 2 of 178 trucks on 2026-11-23,
  // and another driver — one whose phone held the digits — for 138.
  return matchesDriverSearch(f.term, {
    names: [d.full_name, d.samsara_username],
    ids: [d.employee_id],
    units: [...(f.units.get(d.id) ?? []), d.current_hos_vehicle],
    phones: [d.phone],
  });
}

export function filterRoster(
  drivers: readonly Driver[],
  overview: ReadonlyMap<string, DriverOverviewRow>,
  f: RosterRowFilters,
): Driver[] {
  return drivers.filter((d) => {
    if (!matchesExceptFile(d, overview, f)) return false;
    if (!f.file) return true;
    // A driver the rollup does not return (an EFS stub, a terminated file) has no §391.51 picture to
    // match against, so a File word excludes them rather than admitting them as "nothing wrong".
    const row = overview.get(d.id);
    return Boolean(row) && matchesFileFilter(fileChip(row!), f.file);
  });
}

/** How many rows each File word would leave, the other controls as set (D-DQ18). */
export function fileFilterCounts(
  drivers: readonly Driver[],
  overview: ReadonlyMap<string, DriverOverviewRow>,
  f: RosterRowFilters,
): Record<FileFilterKind, number> {
  const counts = Object.fromEntries(FILE_FILTERS.map((k) => [k, 0])) as Record<FileFilterKind, number>;
  for (const d of drivers) {
    const row = overview.get(d.id);
    if (!row || !matchesExceptFile(d, overview, f)) continue;
    const chip = fileChip(row);
    for (const k of FILE_FILTERS) if (matchesFileFilter(chip, k)) counts[k] += 1;
  }
  return counts;
}

/**
 * How many rows each Home time word would leave, every other control as set — File included — so
 * "Overdue (2)" is two rows (the D-DQ18 promise, for D-HT23).
 */
export function homeTimeFilterCounts(
  drivers: readonly Driver[],
  overview: ReadonlyMap<string, DriverOverviewRow>,
  f: RosterRowFilters,
): Record<HomeTimeFilter, number> {
  const counts = Object.fromEntries(HOME_TIME_FILTERS.map((k) => [k, 0])) as Record<HomeTimeFilter, number>;
  for (const d of filterRoster(drivers, overview, { ...f, home: "" })) {
    const state = f.homeStates.get(d.id) ?? null;
    for (const k of HOME_TIME_FILTERS) if (matchesHomeTimeFilter(state, k)) counts[k] += 1;
  }
  return counts;
}

/** How many rows each Consent word would leave, every other control as set (D-DQ18, for ORC-CN4). */
export function consentFilterCounts(
  drivers: readonly Driver[],
  overview: ReadonlyMap<string, DriverOverviewRow>,
  f: RosterRowFilters,
): Record<DriverConsentFilter, number> {
  const counts = Object.fromEntries(DRIVER_CONSENT_FILTERS.map((k) => [k, 0])) as Record<DriverConsentFilter, number>;
  for (const d of filterRoster(drivers, overview, { ...f, consent: "" })) {
    const progress = f.consentOf.get(d.id) ?? null;
    for (const k of DRIVER_CONSENT_FILTERS) if (matchesDriverConsentFilter(progress, k)) counts[k] += 1;
  }
  return counts;
}

/** The three expiry columns, by the requirement each one reads (R4, D-ROS9). */
export const EXPIRY_SORT_KEYS: Record<string, DqRosterColumnKey> = {
  cdl_expiry: "cdl",
  medical_expiry: "medical_card",
  hazmat_expiry: "endorsement_hazmat",
};

/**
 * The roster in the order the URL asks for.
 *
 * - `file` — the File column: worst file first, then soonest due (`compareDqUrgency`, the order the
 *   qualification list opened in), name breaking ties. Descending reverses the files; a driver the
 *   rollup does not return stays last either way, as a blank cell does under `sortRows`.
 * - `cdl_expiry` / `medical_expiry` / `hazmat_expiry` — the date the requirement stops being good,
 *   from the same rollup the cell draws. A requirement with no date sorts last, `sortRows`'s rule.
 * - anything else is a field on the driver, handed to `sortRows` unchanged.
 */
export function sortRoster(
  rows: readonly Driver[],
  sort: SortState,
  overview: ReadonlyMap<string, DriverOverviewRow>,
  consentOf: ReadonlyMap<string, DriverConsentProgress> = new Map(),
): Driver[] {
  // ORC-CN4: least done first (not sent … opened), then said no, then agreed; a driver not yet read sorts last.
  if (sort.key === "consent") {
    return sortRows([...rows], sort, (d) => {
      const p = consentOf.get(d.id);
      return p ? driverConsentRank(p) : null;
    });
  }
  if (sort.key === "file") {
    const known = rows.filter((d) => overview.has(d.id));
    const unknown = rows.filter((d) => !overview.has(d.id));
    const dir = sort.dir === "desc" ? -1 : 1;
    const ordered = [...known].sort(
      (a, b) =>
        dir * compareDqUrgency(overview.get(a.id)!, overview.get(b.id)!) || a.full_name.localeCompare(b.full_name),
    );
    return [...ordered, ...unknown];
  }
  const requirement = sort.key ? EXPIRY_SORT_KEYS[sort.key] : undefined;
  if (requirement) {
    return sortRows([...rows], sort, (d) =>
      overview.get(d.id)?.requirements.find((r) => r.key === requirement)?.goodUntil ?? null,
    );
  }
  return sortRows([...rows], sort);
}
