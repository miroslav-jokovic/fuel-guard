import type { IdleBurnPricing, IdleBurnRates } from "../../idleEngine/burnRate.js";
import { idleBurnRateFor } from "../../idleEngine/burnRate.js";
import type { DeclaredEquipment } from "../../idleEquipmentDeclared.js";
import type { IdleCostBasis } from "../../idleCostBasis.js";
import { IDLE_REPEAT_STOPS } from "../../idleTexts.js";

/**
 * The weekly repeat-idler figures (OPERATIONS-ORCHESTRATOR-PLAN D-ORC21.1, D-ORC25; step ORC-P2): the week's
 * idle stops by truck and by driver, with what they cost. Lane R's briefing calls this and renders it (ORC-R4);
 * this only computes.
 *
 * ── EVERY NUMBER IS DERIVED, NONE RESTATED ────────────────────────────────────────────────────────
 * - **A repeat idler** is D-IT12's own mark: `IDLE_REPEAT_STOPS` messaged stops in the window — the number at
 *   which the desk opens a call line, so the report and the desk name the same people.
 * - **Gallons** are the idle engine's: the carrier's choice of rate (`idle_settings.idle_burn_source`, 0420).
 *   `configured` prices every hour at the cost basis's gal/h (`resolveIdleCostBasis`); `learned` prices each
 *   stop at `idleBurnRateFor` — its truck's declared equipment and the stop's air band — exactly as the engine's
 *   avoidable figure does (`idleEngineAvoidable.ts`). Dollars are those gallons at the basis's $/gal.
 * - Rounding is the engine's too: gallons to cents of a gallon, then dollars from the rounded gallons.
 *
 * Pure: the stops and the pricing are arguments.
 */

export interface IdlingReportStop {
  vehicleId: string;
  unit: string;
  /** Roster driver id; null when nobody was known to be driving. */
  driverId: string | null;
  driverName: string | null;
  idleMinutes: number;
  /** The stop got a message (texted, or in Watch would have been): the repeat count. */
  messaged: boolean;
  equipment: DeclaredEquipment;
  /** The stop's air, for the learned rate's band; null prices at the equipment's fall-back. */
  ambientMilliC: number | null;
}

export interface IdlingReportPricing {
  pricing: IdleBurnPricing;
  rates: Pick<IdleBurnRates, "cells" | "cohorts" | "fleet">;
  basis: Pick<IdleCostBasis, "idleGalPerHour" | "fuelPricePerGal">;
}

export interface IdlingReportRow {
  /** Vehicle id, or driver id. */
  key: string;
  label: string;
  stops: number;
  messagedStops: number;
  idleHours: number;
  gallons: number;
  usd: number;
  /** D-IT12's mark: `IDLE_REPEAT_STOPS` messaged stops in the window. */
  repeat: boolean;
}

export interface IdlingReport {
  from: string;
  to: string;
  pricing: IdleBurnPricing;
  byTruck: IdlingReportRow[];
  byDriver: IdlingReportRow[];
  /** Stops with no known driver: counted in the trucks' rows and the totals, in no driver's. */
  unattributedStops: number;
  totals: Omit<IdlingReportRow, "key" | "label" | "repeat">;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

function gallonsOf(s: IdlingReportStop, p: IdlingReportPricing): number {
  const galPerHour = p.pricing === "learned" ? idleBurnRateFor(p.rates, s.equipment, s.ambientMilliC) : p.basis.idleGalPerHour;
  return (Math.max(0, s.idleMinutes) / 60) * galPerHour;
}

function fold(key: string, label: string, stops: readonly IdlingReportStop[], p: IdlingReportPricing): IdlingReportRow {
  const messagedStops = stops.filter((s) => s.messaged).length;
  const gallons = r2(stops.reduce((a, s) => a + gallonsOf(s, p), 0));
  return {
    key,
    label,
    stops: stops.length,
    messagedStops,
    idleHours: r2(stops.reduce((a, s) => a + Math.max(0, s.idleMinutes), 0) / 60),
    gallons,
    usd: r2(gallons * p.basis.fuelPricePerGal),
    repeat: messagedStops >= IDLE_REPEAT_STOPS,
  };
}

/** Repeat idlers first, then by dollars, then by name — the order a reader acts in. */
const order = (a: IdlingReportRow, b: IdlingReportRow) => Number(b.repeat) - Number(a.repeat) || b.usd - a.usd || a.label.localeCompare(b.label);

function rowsBy(stops: readonly IdlingReportStop[], keyOf: (s: IdlingReportStop) => string | null, labelOf: (s: IdlingReportStop) => string, p: IdlingReportPricing): IdlingReportRow[] {
  const groups = new Map<string, IdlingReportStop[]>();
  for (const s of stops) {
    const k = keyOf(s);
    if (k !== null) groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  return [...groups].map(([k, ss]) => fold(k, labelOf(ss[0]!), ss, p)).sort(order);
}

export function repeatIdlerReport(stops: readonly IdlingReportStop[], pricing: IdlingReportPricing, window: { from: string; to: string }): IdlingReport {
  const t = fold("all", "All", stops, pricing);
  return {
    from: window.from,
    to: window.to,
    pricing: pricing.pricing,
    byTruck: rowsBy(stops, (s) => s.vehicleId, (s) => s.unit, pricing),
    byDriver: rowsBy(stops, (s) => s.driverId, (s) => s.driverName ?? "Unnamed driver", pricing),
    unattributedStops: stops.filter((s) => s.driverId === null).length,
    totals: { stops: t.stops, messagedStops: t.messagedStops, idleHours: t.idleHours, gallons: t.gallons, usd: t.usd },
  };
}
