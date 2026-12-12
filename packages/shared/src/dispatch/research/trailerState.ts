/**
 * RES-2 `trailer_state` — the trailer on the truck, its type and its length (DISPATCH-WORKERS-PLAN §5.2; LOG-3's
 * "the trailer's type fits the load" and "trailer length; weight"). The answer half: pure, over 360's own
 * trailer record (`trailers`: `trailer_type`, `length_ft`, `length_in`) for the trailer the api reader found
 * on the truck.
 *
 * ── INCOMPLETE UNTIL DSW-P0b, ON PURPOSE (D-FG12, O4) ────────────────────────────────────────────
 * McLeod's `R` is mapped to `reefer`; its `V`, on 184 trailers, is left unmapped because it has no single
 * meaning (`MCLEOD-FIELD-GAP-PLAN.md`, plan §2.3). So a trailer with no type, or typed `other`, answers
 * unknown — never "probably a dry van". On 2026-12-09 that was the trailer on 132 of 179 paired trucks
 * (M26). DSW-P0b, the field-gap plan's step, is what raises it; this unit changes nothing when it lands.
 *
 * ── UNKNOWN, AND WHEN ────────────────────────────────────────────────────────────────────────────
 * - No trailer found on the truck. An unpaired truck in 360 is not known to be bobtail, so this is not "no
 *   trailer" (D-DSW18).
 * - The type is not recorded, or is `other`.
 * The length is its own answer: unknown on every trailer today (M20), and LOG-3 turns that into a named gap
 * or a company rule (D-DSW71), never a pass.
 */
import { TRAILER_TYPES, type TrailerType } from "../../fleet.js";
import { unitMeta, unknownAnswer, type UnitAnswer } from "../unit.js";

export const TRAILER_STATE_UNIT = unitMeta("trailer_state", 1);

/** The types that name one kind of trailer. `other` is in the record's list and names none. */
export type KnownTrailerType = Exclude<TrailerType, "other">;
const KNOWN = new Set<string>(TRAILER_TYPES.filter((t) => t !== "other"));

/** The trailer row as stored in `trailers`. */
export interface TrailerRecord {
  id: string;
  unitNumber: string;
  trailerType: string | null;
  lengthFt: number | null;
  lengthIn: number | null;
}

export interface TrailerState {
  trailerId: string;
  unitNumber: string;
  type: KnownTrailerType;
  /** Feet. The record's feet when given, else its inches ÷ 12. */
  lengthFt: UnitAnswer<number>;
}

export function trailerState(input: { truckUnitNumber: string; trailer: TrailerRecord | null }): UnitAnswer<TrailerState> {
  const t = input.trailer;
  if (!t) return unknownAnswer(`truck ${input.truckUnitNumber}: no trailer is paired with it in 360`);
  if (t.trailerType == null || !KNOWN.has(t.trailerType)) {
    return unknownAnswer(`trailer ${t.unitNumber}: its type has no single meaning until DSW-P0b`);
  }
  const lengthFt: UnitAnswer<number> =
    t.lengthFt != null && t.lengthFt > 0
      ? t.lengthFt
      : t.lengthIn != null && t.lengthIn > 0
        ? t.lengthIn / 12
        : unknownAnswer(`trailer ${t.unitNumber}: no length is recorded (M20)`);
  return { trailerId: t.id, unitNumber: t.unitNumber, type: t.trailerType as KnownTrailerType, lengthFt };
}
