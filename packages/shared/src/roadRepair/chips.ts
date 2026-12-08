/**
 * The problem chips — what is wrong with a broken-down unit, in the words a dispatcher picks from
 * (REPAIR-SEARCH-PLAN.md §6.1, D-IRS5). The list comes from our own outside repairs, not from a catalogue:
 * §1.5 measured the VMRS systems on 1,383 job-and-work-order pairs at outside vendors since 2026-03-01, and
 * each chip below is a group of the systems that showed up there.
 *
 * ── A ROW IS ADDED ONLY WITH A MEASUREMENT ────────────────────────────────────────────────────────────
 * The same discipline as `roadsideRepairMatch.ts`: a system joins a chip when our repairs show it, never
 * because it sounds right. `breakdowns.problem_chips` (0681) stores these keys with no CHECK, so this is
 * the one list — the case, the search and the `repairs` worker all read it.
 *
 * ── TWO CHIPS SHARE 032 ON PURPOSE ────────────────────────────────────────────────────────────────────
 * §6.1 puts 032 (cranking: batteries, starters — §1.5's "emergency start") under "Won't start" and, inside
 * its 031–033 range, under "Lights / electrical". Both readings are true of the repair, so a 032 job counts
 * as history for both chips, and `chipsOfVmrsSystem` returns both and lets the caller choose.
 *
 * ── 001 IS A REEFER ONLY ON A TRAILER ─────────────────────────────────────────────────────────────────
 * VMRS 001 is heating and air conditioning. On a tractor it is the cab's air; on one of our trailers it is
 * the refrigeration unit's (§6.1: "082, 001 (trailer)"). The search counts 001 history as reefer history
 * only when the broken-down unit is a trailer.
 */

export const REPAIR_CHIPS = ["tire", "brakes", "no_start", "engine", "electrical", "reefer", "body", "tow", "other"] as const;
export type RepairChip = (typeof REPAIR_CHIPS)[number];

export interface ChipDefinition {
  /** The button's words (§7.7: no jargon). */
  label: string;
  /** How a repair of this kind reads in a reason: "Fixed {noun} for us ×3". */
  noun: string;
  /** VMRS systems (a code's first three characters, `vmrsSystem`) whose repairs count as this chip's history. */
  systems: readonly string[];
  /** Systems that count only on a trailer (001, above). */
  trailerOnlySystems?: readonly string[];
}

export const CHIPS: Record<RepairChip, ChipDefinition> = {
  tire: { label: "Tire or wheel", noun: "tires and wheels", systems: ["017", "018", "051"] },
  brakes: { label: "Brakes / air", noun: "brakes and air", systems: ["013", "016"] },
  no_start: { label: "Won't start / battery", noun: "no-starts", systems: ["032"] },
  engine: { label: "Engine / warning light", noun: "engines", systems: ["045", "044", "042", "043"] },
  electrical: { label: "Lights / electrical", noun: "lights and electrical", systems: ["034", "031", "032", "033"] },
  reefer: { label: "Reefer unit", noun: "reefer units", systems: ["082"], trailerOnlySystems: ["001"] },
  body: { label: "Doors / body / frame", noun: "doors, body and frame", systems: ["002", "071", "072", "077", "014"] },
  tow: { label: "Needs a tow", noun: "tows", systems: ["TOW"] },
  other: { label: "Other (type it)", noun: "repairs", systems: [] },
};

export type RepairUnitKind = "truck" | "trailer";

export function isRepairChip(v: unknown): v is RepairChip {
  return typeof v === "string" && (REPAIR_CHIPS as readonly string[]).includes(v);
}

/** The systems whose repairs count as history for `chip` on this kind of unit. */
export function chipSystems(chip: RepairChip, unitKind: RepairUnitKind): readonly string[] {
  const def = CHIPS[chip];
  return unitKind === "trailer" && def.trailerOnlySystems ? [...def.systems, ...def.trailerOnlySystems] : def.systems;
}

/**
 * The chips a VMRS system belongs to, for a caller that knows the system (a FleetPal defect, a job) and needs
 * the chip. Empty when no chip claims it: the caller then asks a person or uses `other`, never a guess.
 */
export function chipsOfVmrsSystem(system: string | null | undefined, unitKind: RepairUnitKind): RepairChip[] {
  if (!system) return [];
  return REPAIR_CHIPS.filter((c) => chipSystems(c, unitKind).includes(system));
}
