/**
 * The fleet's avoidable-idle verdict, read server-side so the fuel-spend REPORT can carry it.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────────────────────────────
 * The verdict — which trucks had an alternative to running the main engine, and therefore whose idle
 * anybody could have done something about — lived only in a Vue composable. The report could not reach
 * it, so its first version multiplied idle seconds by a burn rate and printed the total as waste. That
 * is the every-truck-is-avoidable over-count `docs/plans/IDLE-AVOIDABLE-HOS.md` was written to kill:
 * 17 of 195 trucks carry a confirmed APU, so for most of the fleet the driver had no choice.
 *
 * The judgement itself is pure and in `@silvicom/shared` (`computeIdleBreakdown`). This is the I/O
 * around it, and it is deliberately the SAME three reads the page makes, so a figure in a document and
 * the same figure on screen come from one implementation.
 *
 * ── ORG SCOPING ──────────────────────────────────────────────────────────────────────────────────
 * Every query filters `org_id`. The service role bypasses RLS, so the filter IS the tenant boundary.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  computeIdleBreakdown,
  computeIdleDriverBoard,
  idleRangeDays,
  type DriverIdleRow,
  type FleetIdleVerdict,
  type TruckIdleVerdict,
  type IdleBreakdownRollupRow,
  type IdleCapability,
  type IdleVehicle,
  IN_SERVICE_VEHICLE_STATUSES,
} from "@silvicom/shared";
import { eachPage } from "../../lib/paging.js";
import { resolveIdleCostBasis } from "./idleCostBasis.js";

const num = (v: unknown): number => (v == null ? 0 : Number(v) || 0);

export async function readFleetIdleVerdict(
  admin: SupabaseClient,
  orgId: string,
  from: string,
  to: string,
): Promise<FleetIdleVerdict | null> {
  return (await readIdleBreakdown(admin, orgId, from, to))?.fleet ?? null;
}

/**
 * The Idling page's Trucks tab and fleet headline for `[from, to]`: `computeIdleBreakdown` over the
 * page's three reads, trucks largest avoidable cost first (AIN-2: `idle_report by=truck`). Null when
 * nothing was recorded, as the page shows "no idle data".
 */
export async function readIdleBreakdown(
  admin: SupabaseClient,
  orgId: string,
  from: string,
  to: string,
): Promise<{ trucks: TruckIdleVerdict[]; fleet: FleetIdleVerdict } | null> {
  const [rows, vehicles, dayPrices, basis] = await Promise.all([
    readRollupRows(admin, orgId, from, to),
    readVehicles(admin, orgId),
    readDayPrices(admin, orgId, from, to),
    // Q9: the report used to resolve its own two-tier basis here, and charged unpriced days a third
    // of a dollar-a-gallon less than the page did for the same fleet. One resolver now, three readers.
    resolveIdleCostBasis(admin, orgId),
  ]);
  if (rows.length === 0 || vehicles.length === 0) return null;

  return computeIdleBreakdown(rows, vehicles, dayPrices, {
    rangeDays: idleRangeDays(rows, from, to),
    costBasis: basis,
  });
}

/**
 * The Trucks tab for `[from, to]` (`readIdleBreakdown`'s answer, unchanged) plus, per truck, the drivers
 * the rollup attributed its idle to, most idle first — the daily briefing's "which trucks idled, and who was
 * in them" (ORC-R1 detail, 2026-12-04). The drivers come from the SAME rows the verdict is computed from
 * (`attributed_driver_id`, the Drivers tab's attribution), so the list cannot name a driver the Drivers
 * tab would not. A truck-day with no attribution adds no name; measured 163 of 164 idling truck-days
 * attributed on 2026-12-03.
 */
export async function readIdleTruckBoard(
  admin: SupabaseClient,
  orgId: string,
  from: string,
  to: string,
): Promise<{ trucks: TruckIdleVerdict[]; fleet: FleetIdleVerdict; driversByVehicle: Map<string, string[]> } | null> {
  const [rows, vehicles, dayPrices, basis, names] = await Promise.all([
    readRollupRows(admin, orgId, from, to),
    readVehicles(admin, orgId),
    readDayPrices(admin, orgId, from, to),
    resolveIdleCostBasis(admin, orgId),
    readDriverNames(admin, orgId),
  ]);
  if (rows.length === 0 || vehicles.length === 0) return null;
  const breakdown = computeIdleBreakdown(rows, vehicles, dayPrices, { rangeDays: idleRangeDays(rows, from, to), costBasis: basis });
  const idleByVehicle = new Map<string, Map<string, number>>();
  for (const r of rows) {
    const name = r.attributed_driver_id ? names.get(r.attributed_driver_id) : undefined;
    if (!name || r.idle_sec <= 0) continue;
    const byName = idleByVehicle.get(r.vehicle_id) ?? new Map<string, number>();
    byName.set(name, (byName.get(name) ?? 0) + r.idle_sec);
    idleByVehicle.set(r.vehicle_id, byName);
  }
  const driversByVehicle = new Map<string, string[]>();
  for (const [vehicleId, byName] of idleByVehicle) driversByVehicle.set(vehicleId, [...byName].sort((a, b) => b[1] - a[1]).map(([n]) => n));
  return { ...breakdown, driversByVehicle };
}

/**
 * The Idling page's Drivers tab for `[from, to]`: `computeIdleDriverBoard` over the same reads the
 * page's `useIdleDrivers` makes, plus driver names (AIN-2: `idle_report by=driver`). A truck is judged over the
 * days with data, as on the Trucks tab (Q-AIN9, `idleDriverBoard.ts`).
 */
export async function readIdleDriverBoard(
  admin: SupabaseClient,
  orgId: string,
  from: string,
  to: string,
): Promise<DriverIdleRow[]> {
  const [rows, vehicles, dayPrices, basis, names] = await Promise.all([
    readRollupRows(admin, orgId, from, to),
    readVehicles(admin, orgId),
    readDayPrices(admin, orgId, from, to),
    resolveIdleCostBasis(admin, orgId),
    readDriverNames(admin, orgId),
  ]);
  if (rows.length === 0) return [];
  return computeIdleDriverBoard(rows, vehicles, names, dayPrices, {
    from,
    to,
    costBasis: basis,
  });
}

/** Also `query_data`'s `idle_days` read (`assistantIdleDataset.ts`): the page's rows, never a second read. */
export async function readDriverNames(admin: SupabaseClient, orgId: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  await eachPage<{ id: string; full_name: string | null }>(
    (a, b) => admin.from("drivers").select("id, full_name").eq("org_id", orgId).order("id", { ascending: true }).range(a, b),
    (batch) => {
      for (const d of batch) if (d.full_name) out.set(String(d.id), d.full_name);
    },
  );
  return out;
}

/** Also `query_data`'s `idle_days` read (`assistantIdleDataset.ts`): the page's rows, never a second read. */
export async function readRollupRows(
  admin: SupabaseClient,
  orgId: string,
  from: string,
  to: string,
): Promise<IdleBreakdownRollupRow[]> {
  const out: IdleBreakdownRollupRow[] = [];
  await eachPage<Record<string, unknown>>(
    (a, b) =>
      admin
        .from("idle_rollup_days")
        .select(
          "vehicle_id, day, drive_sec, idle_sec, off_sec, coverage_sec, managed_idle_sec, continuous_idle_sec, rest_idle_sec, work_idle_sec, other_idle_sec, optimized_envelope_inside_sec, optimized_envelope_outside_sec, optimized_envelope_unknown_sec, optimized_envelope_ambiguous_sec, optimized_envelope_status, optimized_envelope_source, hos_rest_sec, hos_work_sec, hos_unknown_sec, hos_ambiguous_sec, hos_grace_sec, hos_evidence_status, attributed_driver_id",
        )
        .eq("org_id", orgId)
        .gte("day", from)
        .lte("day", to)
        .order("day", { ascending: true })
        .range(a, b),
    (batch) => {
      for (const r of batch) {
        out.push({
          vehicle_id: String(r.vehicle_id),
          day: String(r.day),
          drive_sec: num(r.drive_sec),
          idle_sec: num(r.idle_sec),
          off_sec: num(r.off_sec),
          coverage_sec: num(r.coverage_sec),
          managed_idle_sec: num(r.managed_idle_sec),
          continuous_idle_sec: num(r.continuous_idle_sec),
          rest_idle_sec: num(r.rest_idle_sec),
          work_idle_sec: num(r.work_idle_sec),
          other_idle_sec: num(r.other_idle_sec),
          optimized_envelope_inside_sec: num(r.optimized_envelope_inside_sec),
          optimized_envelope_outside_sec: num(r.optimized_envelope_outside_sec),
          optimized_envelope_unknown_sec: num(r.optimized_envelope_unknown_sec),
          optimized_envelope_ambiguous_sec: num(r.optimized_envelope_ambiguous_sec),
          optimized_envelope_status:
            (r.optimized_envelope_status as IdleBreakdownRollupRow["optimized_envelope_status"]) ?? "not_applicable",
          optimized_envelope_source:
            (r.optimized_envelope_source as IdleBreakdownRollupRow["optimized_envelope_source"]) ?? "none",
          hos_rest_sec: num(r.hos_rest_sec),
          hos_work_sec: num(r.hos_work_sec),
          hos_unknown_sec: num(r.hos_unknown_sec),
          hos_ambiguous_sec: num(r.hos_ambiguous_sec),
          hos_grace_sec: num(r.hos_grace_sec),
          hos_evidence_status:
            (r.hos_evidence_status as IdleBreakdownRollupRow["hos_evidence_status"]) ?? "not_applicable",
          attributed_driver_id: r.attributed_driver_id == null ? null : String(r.attributed_driver_id),
        });
      }
    },
  );
  return out;
}

/**
 * Equipment is the SOURCE OF TRUTH for avoidability, so this reads the admin flags and never infers
 * them. Retired trucks are excluded, matching the page.
 */
/** Also `query_data`'s `idle_days` read (`assistantIdleDataset.ts`): the page's rows, never a second read. */
export async function readVehicles(admin: SupabaseClient, orgId: string): Promise<IdleVehicle[]> {
  const out: IdleVehicle[] = [];
  await eachPage<Record<string, unknown>>(
    (a, b) =>
      admin
        .from("vehicles")
        .select("id, unit_number, has_apu, has_optimized_idle, idle_capability")
        .eq("org_id", orgId)
        .in("status", [...IN_SERVICE_VEHICLE_STATUSES])
        .range(a, b),
    (batch) => {
      for (const v of batch) {
        out.push({
          id: String(v.id),
          unitNumber: String(v.unit_number ?? ""),
          hasApu: (v.has_apu as boolean | null) ?? null,
          hasOptimizedIdle: (v.has_optimized_idle as boolean | null) ?? null,
          learnedCapability: ((v.idle_capability as string | null) ?? "unknown") as IdleCapability,
        });
      }
    },
  );
  return out;
}

/** Each day charged at the diesel price that day actually cost; days without one fall back to the basis. */
async function readDayPrices(
  admin: SupabaseClient,
  orgId: string,
  from: string,
  to: string,
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const { data } = await admin
    .from("fuel_price_days")
    .select("day, effective_price_per_gal")
    .eq("org_id", orgId)
    .gte("day", from)
    .lte("day", to);
  for (const r of (data ?? []) as { day: string; effective_price_per_gal: number | string | null }[]) {
    const price = Number(r.effective_price_per_gal);
    if (Number.isFinite(price) && price > 0) out.set(r.day, price);
  }
  return out;
}
