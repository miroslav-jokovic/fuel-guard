import { chipsOfVmrsSystem, REPAIR_CHIPS, type RepairChip, type RepairUnitKind } from "./chips.js";

/**
 * Which problem chip a signal suggests (REPAIR-SEARCH-PLAN §6.2, RW-S1c): the warning lamp's codes, a DVIR defect,
 * or a trailer's ATIS lamp → the chip `findRepairShops` searches for. A SUGGESTION: the dispatcher (or the
 * `repairs` worker's card) can always change it, and "nothing suggested" is an answer, never a guess.
 *
 * ── LAMP CODES → CHIP, BY THE CONTROLLER THAT RAISED THEM ─────────────────────────────────────────────────
 * A code's `module` is the J1939 source address of its controller (truckFaultCodes.ts; the NUMBER, which a renamed
 * label cannot move). Measured 2026-12-09 on every lamp row kept (`samsara_warnings` kinds `lamp_stop` +
 * `lamp_amber`, 682 rows since 2026-11-27, 0653's retention): 20 addresses plus codes with no address. Each one seen
 * is in the table below — the codes and lamp rows it raised are in the step log
 * (orchestrator-log/2026-12-09-RW-S1c-chip-tables.md). Three answers:
 *   a chip       — §6.2's own mapping (Engine/Exhaust/Transmission → engine; Brakes/Pneumatic → brakes; Tire
 *                  Pressure → tire; Body/Door Controller → electrical);
 *   "none"       — §6.2's "not a road repair": cameras and radar (232, 42), telematics (74, 76, 37), the
 *                  instrument cluster (23) and cruise control (17). Their codes suggest nothing;
 *   "ask"        — seen, but with no name a mechanic would act on (127, 133, 209: Samsara gives no name or SAE's
 *                  "reserved" text) or no chip of §6.1 that holds it (58, the cab's climate control: VMRS 001 on a
 *                  truck is no chip, chips.ts). Seen, so known; suggests nothing.
 * An address in none of the three is a GAP: it suggests nothing and comes back in `unmapped`, so the caller logs it
 * once per module (§6.2) and a person adds a row with a measurement.
 *
 * ── A DVIR DEFECT → CHIP ──────────────────────────────────────────────────────────────────────────────────
 * Two routes, the first one preferred:
 *   FleetPal's defect carries a VMRS component (`fleetpal_defects.component` → `readComponentCodes`) → its system
 *     → `chipsOfVmrsSystem`, the same table our repair history is counted by. No new table.
 *   Samsara's defect carries only `defectTypeId` (`/defects/stream`, verified against the live spec 2026-12-09:
 *     there is no label on the defect). The label is the org's `/defect-types` catalogue's (141 types on our
 *     account, 76 distinct labels, read 2026-12-09); the ids are the org's own, so this table keys on the LABEL.
 *     Measured: 84 `dvir_open` rows since 2026-09-11 — the 38 truck rows carry 13 distinct types, the 46 trailer
 *     rows none. Each of the 13 is below, and each answer is the VMRS system FleetPal gave the SAME defect (60 of
 *     the 84 rows pair with a FleetPal defect by the driver's comment): Lights → 034, Tires → 017, Brakes → 013,
 *     Battery → 032, Engine → 045, Frame Assembly → 014, Windows and Windshield Clean → 002. Five are "ask":
 *     Other (999, "Total Vehicle" — its 7 rows were a bunk heater, a cluster, an oil leak, a windshield…),
 *     Fluid Levels (053), Steering (015) and Air Conditioner (001 on a truck) — no chip holds those systems —
 *     and Wheels, whose one row was a cracked mud flap, not a wheel. A label in neither list is a gap, as above.
 *
 * ── SEVERAL CODES, SEVERAL CHIPS ──────────────────────────────────────────────────────────────────────────
 * A lamp can carry codes from several controllers. Chips come back ordered by how many of the codes point at each
 * (ties in REPAIR_CHIPS order), so `chips[0]` is the one to search for and the rest are offered beside it. 032
 * (Battery) yields no_start before electrical, as `chipsOfVmrsSystem` orders it.
 */

export type ChipAnswer = RepairChip | "none" | "ask";

/** J1939 source address → chip. Every address seen on a lamp row, 2026-12-09 (the comment above). */
export const LAMP_MODULE_CHIPS: Readonly<Record<number, ChipAnswer>> = {
  0: "engine", // Engine #1
  1: "engine", // Engine #2
  3: "engine", // Transmission #1
  61: "engine", // Exhaust Emission Controller
  11: "brakes", // Brakes - System Controller
  48: "brakes", // Pneumatic - System Controller
  51: "tire", // Tire Pressure Controller
  33: "electrical", // Body Controller
  236: "electrical", // Door Controller #1
  232: "none", // Forward Road Image Processor (camera)
  42: "none", // Headway Controller (radar)
  74: "none", // Communications Unit, Cellular
  76: "none", // Communications Unit, Radio
  37: "none", // Off Vehicle Gateway
  23: "none", // Instrument Cluster #1
  17: "none", // Cruise Control
  58: "ask", // Passenger-Operator Climate Control #2 — cab air, no chip
  127: "ask", // no name from Samsara
  133: "ask", // SAE "reserved … self configurable"
  209: "ask", // no name from Samsara
};

/** Samsara DVIR defect-type label (lower-case, trimmed) → chip. Every label seen on a defect, 2026-12-09. */
export const DVIR_DEFECT_LABEL_CHIPS: Readonly<Record<string, ChipAnswer>> = {
  lights: "electrical",
  tires: "tire",
  brakes: "brakes",
  battery: "no_start",
  engine: "engine",
  "frame assembly": "body",
  windows: "body",
  "windshield clean": "body",
  other: "ask",
  "fluid levels": "ask",
  steering: "ask",
  "air conditioner": "ask",
  wheels: "ask",
};

export type ChipSignal =
  /** A lamp row's codes (`samsara_warnings.detail.codes`, TruckFaultCode[]; only `module` is read). */
  | { kind: "lamp"; codes: readonly { module: number | null }[] }
  /** A FleetPal defect's VMRS system (a code's first three characters, `vmrsSystem`). */
  | { kind: "fleetpal_defect"; vmrsSystem: string | null; unitKind: RepairUnitKind }
  /** A Samsara defect's type label, from the org's `/defect-types` (`readDvirDefectTypeLabels`). */
  | { kind: "samsara_defect"; typeLabel: string | null }
  /** A trailer's ATIS lamp: air is being pumped into a tire (§6.2: "ATIS line → Tire (trailer)"). */
  | { kind: "atis" };

export interface ChipSuggestion {
  /** Most-pointed-at first; empty when the signal suggests nothing. */
  chips: RepairChip[];
  /** Lamp modules in no table (null = codes without an address) — log once per module, add a row with a measurement. */
  unmappedModules: (number | null)[];
  /** A defect label in no table — the same. */
  unmappedLabel: string | null;
}

const NOTHING: ChipSuggestion = { chips: [], unmappedModules: [], unmappedLabel: null };

function isChip(a: ChipAnswer | undefined): a is RepairChip {
  return a !== undefined && a !== "none" && a !== "ask";
}

function ordered(counts: Map<RepairChip, number>): RepairChip[] {
  return [...counts.keys()].sort((a, b) => counts.get(b)! - counts.get(a)! || REPAIR_CHIPS.indexOf(a) - REPAIR_CHIPS.indexOf(b));
}

export function suggestChips(signal: ChipSignal): ChipSuggestion {
  switch (signal.kind) {
    case "atis":
      return { ...NOTHING, chips: ["tire"] };
    case "fleetpal_defect":
      return { ...NOTHING, chips: chipsOfVmrsSystem(signal.vmrsSystem, signal.unitKind) };
    case "samsara_defect": {
      const label = signal.typeLabel?.trim().toLowerCase() ?? "";
      if (!label) return NOTHING;
      const answer = Object.hasOwn(DVIR_DEFECT_LABEL_CHIPS, label) ? DVIR_DEFECT_LABEL_CHIPS[label] : undefined;
      if (answer === undefined) return { ...NOTHING, unmappedLabel: label };
      return { ...NOTHING, chips: isChip(answer) ? [answer] : [] };
    }
    case "lamp": {
      const counts = new Map<RepairChip, number>();
      const unmapped = new Set<number | null>();
      for (const c of signal.codes) {
        const answer = c.module === null || !Object.hasOwn(LAMP_MODULE_CHIPS, c.module) ? undefined : LAMP_MODULE_CHIPS[c.module];
        if (answer === undefined) unmapped.add(c.module);
        else if (isChip(answer)) counts.set(answer, (counts.get(answer) ?? 0) + 1);
      }
      return { chips: ordered(counts), unmappedModules: [...unmapped], unmappedLabel: null };
    }
  }
}
