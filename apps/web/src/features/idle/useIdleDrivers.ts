import { computed, type Ref, toValue } from "vue";
import { useQuery } from "@tanstack/vue-query";
import {
  computeIdleDriverBoard,
  type DriverIdleRow,
  type IdleCapability,
  todayInZone,
  daysInRange,
  IN_SERVICE_VEHICLE_STATUSES,
  idleWindow,
} from "@silvicom/shared";
import { supabase } from "@/lib/supabase";
import { useOrgTimezone } from "@/composables/useOrgTimezone";
import type { IdleDateFilter } from "./useIdleScores";
import type { IdleCostBasis } from "@/composables/useIdleCostBasis";
import { fetchRollupRows, fetchDayPrices } from "@/composables/useIdleBreakdown";

export type { DriverIdleRow };

const DEFAULT_COST_BASIS: IdleCostBasis = {
  idleGalPerHour: 0.8,
  fuelPricePerGal: 4.0,
  priceSource: "default",
};

function bounds(f: IdleDateFilter, zone: string) {
  // Compare on the picked calendar date directly (`day` is a calendar date; see useIdleBreakdown).
  /*
   * `idle_rollup_days.day` is a `date`, so the picked day IS the value to compare — no instant, no
   * slice back out of one (D-PREC5 case 1). The defaults read today on the CARRIER's clock; they
   * were `new Date().toISOString().slice(0, 10)`, a UTC day, which after 19:00 Central made the
   * default window end tomorrow (D-PREC6).
   */
  const { from: fromDate, to: toDate } = idleWindow(f, todayInZone(new Date(), zone));
  return { fromDate, toDate, days: daysInRange(fromDate, toDate) };
}

/**
 * The driver idle leaderboard, read from the pre-aggregated idle_rollup_days. Each rollup row already
 * carries the day's DOMINANT driver (idle-event operators + assignment day-overlap — the same two Samsara
 * signals this hook used to combine in the browser from four raw tables), so attribution here is just a
 * group-by. Engine-on/idle are credited for every attributed truck-day; avoidable only where the truck's
 * range verdict is confident AND it has a demonstrated alternative; the score denominator counts only
 * confident trucks, so no one is scored on thin data — all identical semantics to the raw-table version.
 */
export function useIdleDrivers(filters: Ref<IdleDateFilter>, costBasis?: Ref<IdleCostBasis>) {
  // The window is resolved on the carrier's clock, and the zone is in the key so the query re-runs
  // when the org row answers rather than keeping the fallback's numbers on screen.
  const { zone } = useOrgTimezone();
  return useQuery({
    queryKey: ["idle_drivers", filters, zone, computed(() => toValue(costBasis) ?? DEFAULT_COST_BASIS)],
    refetchInterval: 120_000,
    queryFn: async (): Promise<DriverIdleRow[]> => {
      const { fromDate, toDate, days } = bounds(toValue(filters), zone.value);
      const cb = toValue(costBasis) ?? DEFAULT_COST_BASIS;

      const [rows, dayPrices] = await Promise.all([
        fetchRollupRows(fromDate, toDate),
        fetchDayPrices(fromDate, toDate),
      ]);
      const { data: vdata, error: verr } = await supabase
        .from("vehicles")
        .select("id, has_apu, has_optimized_idle, idle_capability")
        .in("status", [...IN_SERVICE_VEHICLE_STATUSES]);
      if (verr) throw new Error(verr.message);
      const vehicles = (vdata ?? []) as {
        id: string;
        has_apu: boolean | null;
        has_optimized_idle: boolean | null;
        idle_capability: string | null;
      }[];

      const { data: ddata, error: derr } = await supabase.from("drivers").select("id, full_name");
      if (derr) throw new Error(derr.message);
      const nameById = new Map(
        ((ddata ?? []) as { id: string; full_name: string }[]).map((d) => [d.id, d.full_name]),
      );

      // The arithmetic is the shared board's (AIN-2), so Ask AI's `idle_report by=driver` is this tab.
      return computeIdleDriverBoard(
        rows,
        vehicles.map((v) => ({
          id: v.id,
          unitNumber: "",
          hasApu: v.has_apu ?? null,
          hasOptimizedIdle: v.has_optimized_idle ?? null,
          learnedCapability: (v.idle_capability ?? "unknown") as IdleCapability,
        })),
        nameById,
        dayPrices,
        { periodDays: days, costBasis: cb },
      );
    },
  });
}
