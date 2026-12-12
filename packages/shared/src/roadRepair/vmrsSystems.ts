import { DVIR_DEFECT_LABEL_CHIPS } from "./chipSignals.js";

/**
 * D-RW81 (RW-R5 slice 3, board orders-v 16): the ONE table mapping the signals we have to a VMRS system (a code's
 * first three characters, `vmrsSystem`) — what "the same problem again" means for a repeat within 30 days. Read by
 * the detector; a signal it does not map links on the unit alone (never a reopen, D-RW81).
 *
 * ── WHERE EACH ROW COMES FROM (no number here is invented) ────────────────────────────────────────────────────
 *   DVIR defect label → system: the measurement behind `DVIR_DEFECT_LABEL_CHIPS` (chipSignals.ts, 2026-12-09): each
 *     label's system is the one FleetPal gave the SAME defect (60 of 84 `dvir_open` rows paired by the driver's
 *     comment). That file recorded the systems in its comment only; here they are data, and a test pins that every
 *     label's chip there is a chip of its system here (`chipsOfVmrsSystem`), so the two tables cannot drift apart.
 *     `other` was FleetPal's 999 "Total Vehicle" — a bunk heater, a cluster, an oil leak: no one problem, so it maps
 *     to nothing (unit alone). `wheels`' one row was a cracked mud flap: no system measured, so nothing.
 *   Lamp controller (J1939 source address) → system, ONLY where the controller names the system and our DVIR pairs
 *     measured it (orders-v 16: "lamp only where the fault code names a system"): Engine #1/#2 → 045 (DVIR Engine),
 *     Brakes - System Controller → 013 (DVIR Brakes), Tire Pressure Controller → 017 (DVIR Tires). Transmission,
 *     exhaust, pneumatic and body controllers name a system we never measured a pair for: they map to nothing.
 *   A tire hand-off (the tire worker, T1#11) and a trailer's ATIS lamp are tires: 017, DVIR Tires' system.
 */

/** Samsara DVIR defect-type label (lower-case, trimmed) → VMRS system, or null (no one system). Keys = the chip table's. */
export const DVIR_DEFECT_LABEL_SYSTEMS: Readonly<Record<keyof typeof DVIR_DEFECT_LABEL_CHIPS & string, string | null>> = {
  lights: "034",
  tires: "017",
  brakes: "013",
  battery: "032",
  engine: "045",
  "frame assembly": "014",
  windows: "002",
  "windshield clean": "002",
  other: null,
  "fluid levels": "053",
  steering: "015",
  "air conditioner": "001",
  wheels: null,
};

/** J1939 source address → VMRS system, only where measured (above). Any other address maps to nothing. */
export const LAMP_MODULE_SYSTEMS: Readonly<Record<number, string>> = { 0: "045", 1: "045", 11: "013", 51: "017" };

/** A tire hand-off and an ATIS lamp: DVIR Tires' system. */
export const TIRE_VMRS_SYSTEM = "017";

/** What one signal on a case says, for the table: the shapes `repairsSignals.ts` and the tire detector store. */
export type VmrsSignal =
  | { kind: "lamp"; codes: readonly { module: number | null }[] }
  | { kind: "dvir"; typeLabel: string | null }
  | { kind: "tire" };

/** The systems a signal names, sorted, without repeats; empty when the table maps nothing (the unit-alone case). */
export function signalVmrsSystems(s: VmrsSignal): string[] {
  const out = new Set<string>();
  if (s.kind === "tire") out.add(TIRE_VMRS_SYSTEM);
  if (s.kind === "dvir") {
    const label = s.typeLabel?.trim().toLowerCase() ?? "";
    const sys = Object.hasOwn(DVIR_DEFECT_LABEL_SYSTEMS, label) ? DVIR_DEFECT_LABEL_SYSTEMS[label as keyof typeof DVIR_DEFECT_LABEL_SYSTEMS] : null;
    if (sys) out.add(sys);
  }
  if (s.kind === "lamp") for (const c of s.codes) if (c.module !== null && Object.hasOwn(LAMP_MODULE_SYSTEMS, c.module)) out.add(LAMP_MODULE_SYSTEMS[c.module]!);
  return [...out].sort();
}

/**
 * D-RW81's rule for a new case on a unit whose repair closed within 30 days: link it to that case (0774
 * `link_breakdown_repeat_as_policy`) — on the shared system when both name one and they share it; on the unit alone
 * (system null) when either names none; not at all when both name systems and none is shared (another problem).
 */
export function repeatLink(newSystems: readonly string[], priorSystems: readonly string[]): { link: false } | { link: true; system: string | null } {
  if (newSystems.length === 0 || priorSystems.length === 0) return { link: true, system: null };
  const shared = newSystems.find((s) => priorSystems.includes(s));
  return shared ? { link: true, system: shared } : { link: false };
}
