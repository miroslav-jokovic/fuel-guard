import type { SupabaseClient } from "@supabase/supabase-js";
import { DATA_CALENDAR_FIELDS, dataCalendarFields, type DataDataset, type DataRow } from "@silvicom/shared";
import { readDriverNames, readRollupRows, readVehicles } from "./fuelIdleVerdict.js";

/**
 * `query_data`'s `idle_days` dataset (D-AIN13, 2026-12-01): one row per truck per day of the Idling page's
 * rollup — how long the engine idled, drove and ran, and how the idle splits between off-duty rest and on-duty
 * work — so Ask 360 can answer the shapes `idle_report` does not: idle on weekends, idle per driver per week,
 * which trucks idle most while their driver is on duty, idle on trucks with an APU against those without.
 *
 * ── WHY THESE READS ──────────────────────────────────────────────────────────────────────────────
 * `readRollupRows`, `readVehicles` and `readDriverNames` are the three reads the Idling page's figures are
 * computed from (`fuelIdleVerdict.ts`), exported for this file rather than restated. A row is kept only
 * for a truck `readVehicles` returns — the in-service trucks — because the page counts only those
 * (`computeIdleBreakdown` walks the vehicles, not the rows), so a sold truck's old days are in neither.
 *
 * ── WHAT IS DELIBERATELY NOT A FIELD ─────────────────────────────────────────────────────────────
 * AVOIDABLE idle and its COST. The page's avoidable figure is a verdict over a whole PERIOD per truck —
 * coverage judged against the days with data, APU and optimised-idle trucks excused, each day priced at
 * that day's diesel (`docs/plans/IDLE-AVOIDABLE-HOS.md`) — so a sum of per-day pieces is not the page's
 * number and would be the second definition D-AIN4 (as narrowed) forbids. The dataset says so and points
 * at `idle_report`, which returns the page's own figure. Hours here are measured hours, nothing judged.
 *
 * ORG-SCOPED: each of the three reads filters `org_id` itself (the service role bypasses RLS).
 */
export const IDLE_DAYS_DATASET: DataDataset = {
  key: "idle_days",
  description:
    "One row per in-service truck per day from the Idling page's records: engine idle, driving and engine-on hours, " +
    "and idle split by the driver's duty status (off-duty rest vs on-duty work). Use it for idle hours by weekday, " +
    "week, driver or truck, idle while on duty, APU vs no-APU trucks. For idle percentage, divide sum(idle_hours) by " +
    "sum(engine_on_hours) with a ratio, never average a per-day figure. NOT for avoidable idle, idle cost or the idle " +
    "score: those are the Idling page's official figures, use idle_report.",
  fields: {
    date: { type: "date", description: "The day, YYYY-MM-DD." },
    ...DATA_CALENDAR_FIELDS,
    truck: { type: "text", description: "Truck unit number." },
    driver: { type: "text", description: "The driver the day's idle is attributed to; empty when none could be." },
    idle_hours: { type: "number", description: "Engine running, truck not moving, hours." },
    drive_hours: { type: "number", description: "Driving hours." },
    engine_on_hours: { type: "number", description: "idle_hours + drive_hours." },
    rest_idle_hours: { type: "number", description: "Idle while the driver was off duty or in the sleeper (rest), hours." },
    work_idle_hours: { type: "number", description: "Idle while the driver was on duty not driving (loading, waiting), hours." },
    apu: { type: "text", description: "yes, no or unknown: the truck has an auxiliary power unit." },
    optimized_idle: { type: "text", description: "yes, no or unknown: the truck has optimized idle (auto start/stop)." },
  },
};

const hours = (sec: number | null | undefined): number => Math.round(((sec ?? 0) / 3600) * 100) / 100;
const yesNo = (v: boolean | null): string => (v == null ? "unknown" : v ? "yes" : "no");

export async function readIdleDataset(admin: SupabaseClient, orgId: string, range: { from: string; to: string }): Promise<DataRow[]> {
  const [rows, vehicles, names] = await Promise.all([
    readRollupRows(admin, orgId, range.from, range.to),
    readVehicles(admin, orgId),
    readDriverNames(admin, orgId),
  ]);
  const byId = new Map(vehicles.map((v) => [v.id, v]));
  const out: DataRow[] = [];
  for (const r of rows) {
    const v = byId.get(r.vehicle_id);
    if (!v) continue;
    out.push({
      date: r.day,
      ...dataCalendarFields(r.day),
      truck: v.unitNumber || null,
      driver: r.attributed_driver_id ? (names.get(r.attributed_driver_id) ?? null) : null,
      idle_hours: hours(r.idle_sec),
      drive_hours: hours(r.drive_sec),
      engine_on_hours: hours((r.idle_sec ?? 0) + (r.drive_sec ?? 0)),
      rest_idle_hours: hours(r.rest_idle_sec),
      work_idle_hours: hours(r.work_idle_sec),
      apu: yesNo(v.hasApu),
      optimized_idle: yesNo(v.hasOptimizedIdle),
    });
  }
  return out;
}
