import { vmrsSystem } from "../roadsideRepairMatch.js";

/**
 * "Used before near here" — what a store has fixed for us, in facts a dispatcher reads at a glance
 * (REPAIR-SEARCH-PLAN.md RS3, D-IRS3): "Brakes ×3, last Oct 2026 · came back once · median $640".
 *
 * The system is `vmrsSystem` from `roadsideRepairMatch.ts` — one definition, which also keeps FleetPal's own
 * letter codes (`TOW`, `OCH` oil change, `MI6` inspection; §1.5 measured them on outside repairs).
 *
 * Pure. The rows come from `fleetpal_repairs_at_locations` (0674), and each FleetPal component id's VMRS
 * code from `fleetpal/vmrs.ts` (live and cached; codes may be held, descriptions never — D-FP8). The
 * SYSTEM is the code's first three digits, the level VMRS groups repairs at and the level the roadside
 * flow already measured to mean something (`roadsideRepairMatch.ts`: 013 brakes, 017 tires, 018 wheels,
 * 034 lighting).
 *
 * ── A COMEBACK ─────────────────────────────────────────────────────────────────────────────────────
 * The same unit had the same SYSTEM worked on again within `COMEBACK_DAYS`, at any vendor or our own shop.
 * Not proof the repair was bad — a second tire can fail — so it is shown as a count beside the repairs,
 * never as a verdict, and the search only lowers a shop within its group for it (plan §6.4).
 */

/** The window the plan defines a comeback by. 0674 takes it as a parameter so this is the only copy. */
export const COMEBACK_DAYS = 30;
/** How far back "used before" looks (plan §5.4). */
export const USED_BEFORE_MONTHS = 24;

export interface RepairAtLocationRow {
  vendor_location_id: string;
  work_order_id: string;
  reference_number: string | null;
  completed: string;
  amount: number | string | null;
  component_ids: string[];
  later_component_ids: string[];
}

/** One VMRS system at one store. */
export interface SystemHistory {
  /** The VMRS system code, e.g. "013". "unknown" when no component on the repair resolves. */
  system: string;
  repairs: number;
  lastAt: string;
  /** Median of what we paid that store per repair, or null when no repair had an amount. */
  medianAmount: number | null;
  comebacks: number;
}

export interface StoreHistory {
  vendorLocationId: string;
  repairs: number;
  lastAt: string;
  systems: SystemHistory[];
}


const median = (xs: number[]): number | null => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : Math.round(((s[mid - 1]! + s[mid]!) / 2) * 100) / 100;
};

/**
 * Group the rows by store, then by system. A repair that touched two systems counts once under each — a
 * brake job that also replaced a lamp is a brake repair AND a lighting repair at that store.
 */
export function summariseUsedBefore(rows: readonly RepairAtLocationRow[], codeOf: (componentId: string) => string | null): StoreHistory[] {
  const byStore = new Map<string, RepairAtLocationRow[]>();
  for (const r of rows) {
    const list = byStore.get(r.vendor_location_id) ?? [];
    list.push(r);
    byStore.set(r.vendor_location_id, list);
  }
  const systemsOf = (ids: readonly string[]) => {
    const out = new Set<string>();
    for (const id of ids) {
      const s = vmrsSystem(codeOf(id));
      if (s) out.add(s);
    }
    return out;
  };

  const out: StoreHistory[] = [];
  for (const [store, repairs] of byStore) {
    const bySystem = new Map<string, { at: string[]; amounts: number[]; comebacks: number }>();
    for (const r of repairs) {
      const mine = systemsOf(r.component_ids);
      const later = systemsOf(r.later_component_ids);
      const keys = mine.size ? [...mine] : ["unknown"];
      const amount = r.amount == null ? null : Number(r.amount);
      for (const k of keys) {
        const e = bySystem.get(k) ?? { at: [], amounts: [], comebacks: 0 };
        e.at.push(r.completed);
        if (amount != null && Number.isFinite(amount)) e.amounts.push(amount);
        if (k !== "unknown" && later.has(k)) e.comebacks++;
        bySystem.set(k, e);
      }
    }
    const systems: SystemHistory[] = [...bySystem.entries()]
      .map(([system, e]) => ({
        system,
        repairs: e.at.length,
        lastAt: e.at.reduce((a, b) => (a > b ? a : b)),
        medianAmount: median(e.amounts),
        comebacks: e.comebacks,
      }))
      // Most repairs first; a tie goes to the more recent — the order a dispatcher reads them in.
      .sort((a, b) => b.repairs - a.repairs || (a.lastAt < b.lastAt ? 1 : -1));
    out.push({
      vendorLocationId: store,
      repairs: repairs.length,
      lastAt: repairs.reduce((a, r) => (a > r.completed ? a : r.completed), repairs[0]!.completed),
      systems,
    });
  }
  return out;
}
