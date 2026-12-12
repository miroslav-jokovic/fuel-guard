/**
 * RES-4 `driver_file` — for each driver on the truck: CDL and medical-card expiry, endorsements, TWIC, licence
 * restrictions, and whether the driver is cleared for dispatch (DISPATCH-WORKERS-PLAN §5.2; LOG-3's driver
 * rows). The answer half: pure, over the DQ file's own cells (`getComplianceOverview` → `dqRosterCells`),
 * the driver's `certifications` rows of kind `endorsement` and `twic`, and the dispatch door's yes or no
 * (`returnToDutyBlocked`).
 *
 * ── CLEARED IS ONE FACT, AND ITS REASON IS NOT DISPATCH'S (D-DSW70) ─────────────────────────────
 * The caller passes a boolean and nothing else; this unit has no field that could carry why. The reason stays
 * with the safety office and never reaches the flow record or a model (D-UI9, D-DSW58).
 *
 * ── UNKNOWN FIELD BY FIELD, BECAUSE THE FILE IS EMPTY WHERE IT IS (M9, M21) ──────────────────────
 * A load that needs nothing special must not fail because the driver's endorsements are not on file — so
 * each fact is its own answer, and LOG-3 reads only the ones the load asks for (D-DSW14 fails closed on
 * those). Unknown:
 * - the CDL or the medical card is missing from the DQ file, or is on file with no expiry (`expiryUnknown`):
 *   a licence with no date is a data defect, not a licence that never ends (`dqFile.ts`);
 * - no endorsement row at all: no driver has one on file today (M9), so "none" here means "not recorded",
 *   never "holds none";
 * - no TWIC row: the same reading;
 * - licence restrictions: always — 360 records none for any driver (M21, U59).
 * The whole unit is unknown only when the truck has no driver seated.
 */
import type { DqRosterCell } from "../../dqFile.js";
import { unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const DRIVER_FILE_UNIT = unitMeta("driver_file", 1);

/** One `certifications` row of kind `endorsement` (the letter in `qualifier`) or `twic`, not superseded. */
export interface CredentialRow {
  qualifier: string | null;
  expiresAt: string | null;
}

export interface DriverFileSeat {
  driverId: string;
  /** The DQ file's `cdl` and `medical_card` cells (`dqRosterCells`); null when the file has no such item. */
  cdl: DqRosterCell | null;
  medicalCard: DqRosterCell | null;
  endorsements: readonly CredentialRow[];
  twic: readonly CredentialRow[];
  /** `returnToDutyBlocked` — the yes or no, never the reason (D-DSW70). */
  blocked: boolean;
}

export interface DriverFile {
  driverId: string;
  cdlGoodUntil: UnitAnswer<string>;
  medicalCardGoodUntil: UnitAnswer<string>;
  /** Each endorsement letter on file with its expiry (null = the row records none). */
  endorsements: UnitAnswer<Array<{ code: string; goodUntil: string | null }>>;
  /** The latest TWIC expiry on file; null = a TWIC row that records no expiry. */
  twicGoodUntil: UnitAnswer<string | null>;
  restrictions: UnitAnswer<string[]>;
  clearedForDispatch: boolean;
}

function goodUntil(cell: DqRosterCell | null, what: string, driverId: string): UnitAnswer<string> {
  if (!cell || cell.state === "missing") return unknownAnswer(`driver ${driverId}: no ${what} in the DQ file`);
  if (cell.expiryUnknown || cell.goodUntil == null) return unknownAnswer(`driver ${driverId}: the ${what} on file records no expiry`);
  return cell.goodUntil;
}

/** The later of two expiries, where null (none recorded) is neither later nor earlier: a dated row wins. */
const later = (a: string | null, b: string | null): string | null => (a == null ? b : b == null ? a : a > b ? a : b);

function seatFile(s: DriverFileSeat): DriverFile {
  const codes = s.endorsements
    .map((e) => ({ code: (e.qualifier ?? "").trim().toUpperCase(), goodUntil: e.expiresAt }))
    .filter((e) => e.code.length > 0);
  return {
    driverId: s.driverId,
    cdlGoodUntil: goodUntil(s.cdl, "CDL", s.driverId),
    medicalCardGoodUntil: goodUntil(s.medicalCard, "medical card", s.driverId),
    endorsements: codes.length ? codes : unknownAnswer(`driver ${s.driverId}: no endorsement is on file (M9)`),
    twicGoodUntil: s.twic.length
      ? s.twic.reduce<string | null>((acc, t) => later(acc, t.expiresAt), null)
      : unknownAnswer(`driver ${s.driverId}: no TWIC is on file`),
    restrictions: unknownAnswer("licence restrictions are not recorded for any driver (M21)"),
    clearedForDispatch: !s.blocked,
  };
}

export function driverFile(input: { unitNumber: string; seats: readonly DriverFileSeat[] }): UnitAnswer<{ drivers: DriverFile[] }> {
  if (input.seats.length === 0) return unknownAnswer(`truck ${input.unitNumber}: no driver seated`);
  return { drivers: input.seats.map(seatFile) };
}
