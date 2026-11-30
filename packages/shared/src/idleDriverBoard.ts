/**
 * The Idling page's Drivers tab — each driver's engine-on, idle and AVOIDABLE idle for a range — as
 * one pure function, so the page and Ask AI's `idle_report by=driver` read the same figure.
 *
 * ── WHY IT MOVED HERE (AIN-2, Q-AIN8 (a), 2026-11-29) ────────────────────────────────────────────
 * It was the body of `apps/web/src/features/idle/useIdleDrivers.ts`, computed in the browser from
 * the rollup rows. The assistant's `idling_summary` answered "who are the worst idlers?" with a
 * different figure — raw `idle_events` seconds and every idle minute's cost, APU trucks included —
 * because the page's figure was unreachable from the server. D-AIN4 says an AI figure is a page's,
 * so the arithmetic moved here VERBATIM and both callers run it; nothing about the page changed.
 *
 * ── HOW ATTRIBUTION WORKS ────────────────────────────────────────────────────────────────────────
 * Each rollup row carries the day's DOMINANT driver (`attributed_driver_id`: idle-event operators
 * plus assignment day-overlap), so a driver is a group-by over truck-days. Engine-on and idle are
 * credited for every attributed truck-day; avoidable only where the truck's RANGE verdict is
 * confident AND it has a demonstrated alternative (`computeAvoidable`), split per day by
 * `avoidableDaySeconds` — the split the Trucks tab uses, so a driver's dollars and their truck's are
 * the same dollars — and each day is charged at that day's diesel price. The score's denominator
 * counts confident trucks only, so nobody is scored on thin data.
 *
 * ── ONE DAY COUNT FOR BOTH TABS (Q-AIN9, ruled 2026-11-29) ──────────────────────────────────────
 * A truck is judged over `idleRangeDays` — the days the rollup HAS data for, capped by the span asked —
 * exactly as `computeIdleBreakdown` judges it for the Trucks tab. Until this ruling the Drivers tab
 * divided by every day asked (`daysInRange`), so over a range reaching before rollup history (or across
 * a feed gap) a truck could be judged on one tab and "too little data" on the other, and a driver's
 * avoidable dollars stopped summing to their trucks'. That is the same production finding that
 * introduced `idleRangeDays` (a 3-month range zeroed the fleet card), so the rule is taken here from
 * the rows, never passed in: a caller cannot hand the two tabs different denominators again.
 */
import { avoidableCostByDay, computeAvoidable, idleScore } from "./idleAvoidable.js";
import {
  avoidableDaySeconds,
  idleRangeDays,
  dutyEvidenceFor,
  envelopeFor,
  groupRollupByVehicle,
  sumRollupByVehicle,
  type IdleBreakdownRollupRow,
  type IdleCostBasisInput,
  type IdleVehicle,
} from "./idleBreakdown.js";

/** One driver's idle scorecard for the range, attributed from the rollup's per-day dominant driver. */
export interface DriverIdleRow {
  driverId: string; // our driver id, or "__unattributed__"
  driverName: string;
  engineOnH: number;
  idleH: number;
  avoidableH: number;
  avoidableUsd: number;
  idlePct: number;
  score: number | null; // avoidable ÷ engine-on
}

export const UNATTRIBUTED_DRIVER_ID = "__unattributed__";

const hrs = (sec: number) => Math.round(sec / 360) / 10;

/** Rows largest avoidable cost first, then avoidable hours — the page's leaderboard order. */
export function computeIdleDriverBoard(
  rows: readonly IdleBreakdownRollupRow[],
  vehicles: readonly IdleVehicle[],
  driverNames: ReadonlyMap<string, string>,
  dayPrices: Map<string, number>,
  opts: { from: string; to: string; costBasis: IdleCostBasisInput },
): DriverIdleRow[] {
  const sums = sumRollupByVehicle(rows);
  const rowsByVehicle = groupRollupByVehicle(rows);
  const vehById = new Map(vehicles.map((v) => [v.id, v]));
  const periodSec = idleRangeDays(rows, opts.from, opts.to) * 86_400;

  // Truck verdict over the whole range (confident + hasAlternative) — only confident trucks feed scoring.
  const verdict = new Map<string, { confident: boolean; hasAlternative: boolean; byDay: Map<string, number> }>();
  for (const v of vehicles) {
    const s = sums.get(v.id);
    if (!s) continue;
    const equipment = { hasApu: v.hasApu, hasOptimizedIdle: v.hasOptimizedIdle, learnedCapability: v.learnedCapability };
    const r = computeAvoidable({
      driveSec: s.drive,
      idleSec: s.idle,
      offSec: s.off,
      coverageSec: s.cov,
      periodSec,
      // Mode SUMS are all computeAvoidable uses — two synthetic sessions reproduce it exactly.
      sessions: [
        { idleSec: s.continuous, mode: "continuous" },
        { idleSec: s.managed, mode: "apu_or_off" },
      ],
      ...equipment,
      optimizedEnvelope: envelopeFor(s, v.hasOptimizedIdle),
      dutyEvidence: dutyEvidenceFor(s),
    });
    verdict.set(v.id, {
      confident: r.confident,
      hasAlternative: r.hasAlternative,
      byDay: new Map(
        avoidableDaySeconds(rowsByVehicle.get(v.id) ?? [], equipment, {
          avoidableIdleSec: r.avoidableIdleSec,
          reducibleIdleSec: r.reducibleIdleSec,
        }).map((d) => [d.day, d.avoidableIdleSec]),
      ),
    });
  }

  type Tot = {
    engineOnSec: number;
    idleSec: number;
    avoidableSec: number;
    confidentEngineOnSec: number;
    /** Avoidable seconds kept per DAY, so each day can be charged at that day's diesel price. */
    avoidableByDay: Map<string, number>;
  };
  const byDriver = new Map<string | null, Tot>();
  for (const r of rows) {
    if (!vehById.has(r.vehicle_id)) continue; // retired trucks excluded, as on the Trucks tab
    const ver = verdict.get(r.vehicle_id);
    const driverId = r.attributed_driver_id ?? null;
    const engineOnSec = Number(r.drive_sec) + Number(r.idle_sec);
    const t = byDriver.get(driverId) ?? {
      engineOnSec: 0,
      idleSec: 0,
      avoidableSec: 0,
      confidentEngineOnSec: 0,
      avoidableByDay: new Map<string, number>(),
    };
    t.engineOnSec += engineOnSec;
    t.idleSec += Number(r.idle_sec);
    t.confidentEngineOnSec += ver?.confident ? engineOnSec : 0;
    if (ver?.confident && ver.hasAlternative) {
      const daySec = ver.byDay.get(r.day) ?? 0;
      t.avoidableSec += daySec;
      t.avoidableByDay.set(r.day, (t.avoidableByDay.get(r.day) ?? 0) + daySec);
    }
    byDriver.set(driverId, t);
  }

  const out: DriverIdleRow[] = [...byDriver.entries()].map(([driverId, t]) => ({
    driverId: driverId == null ? UNATTRIBUTED_DRIVER_ID : driverId,
    driverName: driverId == null ? "Unattributed" : (driverNames.get(driverId) ?? "Unknown driver"),
    engineOnH: hrs(t.engineOnSec),
    idleH: hrs(t.idleSec),
    avoidableH: hrs(t.avoidableSec),
    avoidableUsd: avoidableCostByDay(
      [...t.avoidableByDay].map(([day, sec]) => ({ day, avoidableIdleSec: sec, reducibleIdleSec: 0 })),
      dayPrices,
      { idleGalPerHour: opts.costBasis.idleGalPerHour, fuelPricePerGal: opts.costBasis.fuelPricePerGal },
    ).avoidable.usd,
    idlePct: t.engineOnSec > 0 ? Math.round((t.idleSec / t.engineOnSec) * 1000) / 10 : 0,
    score: idleScore(t.avoidableSec, t.confidentEngineOnSec),
  }));
  out.sort((a, b) => b.avoidableUsd - a.avoidableUsd || b.avoidableH - a.avoidableH);
  return out;
}
