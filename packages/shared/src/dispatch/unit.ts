/**
 * The dispatch-worker unit contract (DISPATCH-WORKERS-PLAN §5, D-DSW16, D-DSW18).
 *
 * Every dispatch unit — a research reader, a pure logic rule, a check — has one name, one
 * version, one typed input and one typed output (D-DSW16). Its output is either the value or
 * an `Unknown`: a reason, never a guess (D-DSW18). A rule that needs an unknown fact answers
 * no (D-DSW14) and names the missing fact (D-DSW98); a flow whose required unit answered
 * unknown hands the case to a person with that reason (§5.7).
 *
 * The shape is the one repair research already uses (`ops/playbooks/repairsTools.ts`,
 * D-RW12: `T | { unknownWhy: string }`), so the two builds read alike and a later merge of
 * the two contracts is a rename, not a migration. It reaches the flow record in DSW-F1b,
 * where `UnitMeta` keys a `dispatch_unit_runs` row — hence the key pattern below is the
 * same snake_case shape the flow record's unit column accepts.
 *
 * This file is the only definition: the RSCH, RULES and HOURS lanes import it, and never
 * restate it (CLAUDE.md "deriving beats restating").
 */

/** Why a unit could not give its value. The string is shown to the person who takes the case. */
export type Unknown = { unknownWhy: string };

/** A unit's answer: the value, or the reason it is unknown (D-DSW18). */
export type UnitAnswer<T> = T | Unknown;

/**
 * True when an answer is unknown. Checks for an own `unknownWhy` string, so a value type that
 * happens to be an object is never mistaken for one — unless it carries that very field, which
 * a unit's value type must not (the contract reserves the name).
 */
export function isUnknown<T>(x: UnitAnswer<T>): x is Unknown {
  return (
    typeof x === "object" &&
    x !== null &&
    Object.prototype.hasOwnProperty.call(x, "unknownWhy") &&
    typeof (x as Unknown).unknownWhy === "string"
  );
}

/**
 * The longest reason the flow record keeps: `dispatch_unit_runs.unknown_why` is checked to 1–300
 * characters (DSW-F1, D-DSW19). Refusing a longer one here fails the unit's own test, not the
 * flow record's insert in Shadow.
 */
export const UNKNOWN_WHY_MAX = 300;

/**
 * Builds an unknown answer. An empty reason is refused: the person who takes the case must be
 * told which fact was missing (D-DSW98), and "" tells them nothing. So is one the flow record
 * cannot store (`UNKNOWN_WHY_MAX`).
 */
export function unknownAnswer(why: string): Unknown {
  const unknownWhy = why.trim();
  if (unknownWhy.length === 0) throw new Error("unknownAnswer(): a unit must say why its answer is unknown (D-DSW98)");
  if (unknownWhy.length > UNKNOWN_WHY_MAX) {
    throw new Error(`unknownAnswer(): a reason is at most ${UNKNOWN_WHY_MAX} characters (the flow record's limit), got ${unknownWhy.length}`);
  }
  return { unknownWhy };
}

/** A unit's key: lower snake_case, starting with a letter, 2–63 characters (`trip_math`, `hos_trip_plan`). */
export const UNIT_KEY_PATTERN = /^[a-z][a-z0-9_]{1,62}$/;

/** Who a unit is and which version of its rule ran (D-DSW16; the flow record stores both, D-DSW19). */
export interface UnitMeta {
  key: string;
  version: number;
}

/**
 * Declares a unit's meta, refusing a malformed key or a version that is not a positive integer.
 * Units declare their meta once at module load, so a bad declaration fails the unit's own test
 * file rather than a flow run in Shadow.
 */
export function unitMeta(key: string, version: number): UnitMeta {
  if (!UNIT_KEY_PATTERN.test(key)) throw new Error(`unitMeta(): key "${key}" must match ${UNIT_KEY_PATTERN}`);
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(`unitMeta(): version of "${key}" must be a positive integer, got ${version}`);
  }
  return { key, version };
}
