<script setup lang="ts">
import { afterReset, epochGated, useDetectionEpoch } from "@/composables/useDetectionEpoch";
import { computed } from "vue";
import { useQuery } from "@tanstack/vue-query";
import type { ChartConfiguration } from "chart.js";
import { computeSubjectMpg, plausibleFillMpg, type Anomaly, type FuelTransaction } from "@silvicom/shared";
import { AppCard as BaseCard, FactList, type Fact, QueryState } from "@silvicom/ui";
import { supabase } from "@/lib/supabase";
import BaseChart from "@/components/BaseChart.vue";
import StatusBadge from "@/components/StatusBadge.vue";
import { viz, areaFill } from "@/lib/chartTheme";
import DriverRecentFills from "./DriverRecentFills.vue";

/**
 * A driver's fuel history — the driver page's Fuel tab (DRIVER-PAGE-REDESIGN-PLAN D-DP8).
 *
 * It reads the detection epoch (D-CF9), which moved from `features/anomalies` to `@/composables` for
 * it: a feature may not import another's internals (`lint:boundaries`), and the epoch is read by the
 * anomalies feature, the truck page and this tab — shared code, so it lives where shared code lives.
 *
 * Moved out of `DriverDetailPage` when the page's tabs became real tabs: mounted only while the Fuel
 * tab is open, so the fills and anomalies are read only by somebody who looks at them, rather than on
 * every visit to a driver. The host mounts it only for a reader with `fuel: view` — the reason the
 * queries carried a `canSeeFuel` switch until now (audit 2026-10-03 finding 1, migration 0416): a
 * component that is never mounted sends no request, which is a stronger form of the same rule.
 *
 * The page's "Driver summary" card is gone (F4): its status moved to the header and its four fuel
 * figures are the first line here, where they belong.
 */
const props = defineProps<{ driverId: string }>();
const id = computed(() => props.driverId);

const PAGE = 500;

async function fetchAllFills(driverId: string): Promise<FuelTransaction[]> {
  const rows: FuelTransaction[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await supabase
      .from("fuel_transactions")
      // `miles_since_last` is selected because this driver's MPG is now a ratio of sums over those
      // spans (M4, D-MPG3) rather than a gallon-weighted mean of `computed_mpg` — see `driverMpg`.
      .select(
        "id, org_id, vehicle_id, driver_id, fueled_at, odometer, miles_since_last, gallons, price_per_gal, total_cost, location_text, state, source, computed_mpg, has_anomaly, max_severity, ai_risk_level, created_at",
      )
      .eq("driver_id", driverId)
      .eq("is_canonical", true)
      .order("fueled_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(error.message);
    const batch = (data ?? []) as FuelTransaction[];
    rows.push(...batch);
    if (batch.length < PAGE) return rows;
  }
}


// The fuel panels wait for their reads (F9/F10, US6b): a failed read drew "No fills yet" and "No
// anomalies", claims about the driver made by a request that never reached them.
const txnsQuery = useQuery({
  queryKey: ["driver-fills", id],
  enabled: computed(() => Boolean(id.value)),
  queryFn: () => fetchAllFills(id.value),
});
const txns = txnsQuery.data;

// D-CF9 (0439): cases before the org's detection start date are not listed (useDetectionEpoch.ts).
const epochGate = useDetectionEpoch();
const { epoch: detectionEpoch, ready: epochReady } = epochGate;
const anomaliesQuery = useQuery({
  queryKey: ["driver-anomalies", id, detectionEpoch],
  enabled: computed(
    () => Boolean(id.value) && txns.value !== undefined && epochReady.value,
  ),
  queryFn: async (): Promise<Anomaly[]> => {
    const transactionIds = (txns.value ?? []).map((t) => t.id);
    if (transactionIds.length === 0) return [];
    const { data, error } = await afterReset(
      supabase
        .from("anomalies")
        .select(
          "id, severity, status, rule_id, message, created_at, transaction_id, org_id, vehicle_id, evidence, source, assigned_to, resolved_by, resolved_at, resolution_note, version, updated_at, fueled_at",
        )
        .in("transaction_id", transactionIds)
        .neq("status", "superseded"),
      detectionEpoch.value,
    ).order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return (data ?? []) as Anomaly[];
  },
});
const anomalies = anomaliesQuery.data;
/**
 * The anomalies are read for the fills' ids and after the detection date, so a failed read of either
 * is their failure too (`epochGated` folds the date in; the fills are this page's own).
 */
const anomaliesRead = epochGated(anomaliesQuery, epochGate);
const anomaliesFailed = computed(() => anomaliesRead.isError.value || txnsQuery.isError.value);
function retryAnomalies(): void {
  if (txnsQuery.isError.value) void txnsQuery.refetch();
  else anomaliesRead.refetch();
}

// The band is `MPG_PLAUSIBLE_MIN/MAX` from `@silvicom/shared`, not the `>= 1 && <= 40` this line used
// to hardcode. One definition of "this odometer reading is corrupt", and it lives beside the
// arithmetic that applies it (M4, D-MPG1).
const mpgPoints = computed(() =>
  (txns.value ?? []).filter(
    (t) => t.computed_mpg != null && plausibleFillMpg(Number(t.computed_mpg)),
  ),
);
const mpgChart = computed<ChartConfiguration>(() => ({
  type: "line",
  data: {
    labels: mpgPoints.value.map((t) => t.fueled_at.slice(0, 10)),
    datasets: [
      {
        label: "MPG",
        data: mpgPoints.value.map((t) => Number(t.computed_mpg)),
        borderColor: viz.brand,
        backgroundColor: areaFill("--viz-brand"),
        fill: true,
        tension: 0.35,
        borderWidth: 2.5,
        pointRadius: 0,
        pointHitRadius: 12,
      },
    ],
  },
  options: { responsive: true, maintainAspectRatio: false },
}));

const recent = computed(() => [...(txns.value ?? [])].reverse().slice(0, 20));
// A dash until the list has answered — a count of an unread list is not zero.
const openAnomalies = computed(() =>
  anomalies.value
    ? anomalies.value.filter((a) => a.status === "open" || a.status === "investigating").length
    : null,
);
const totalGallons = computed(() =>
  (txns.value ?? []).reduce((sum, t) => sum + Number(t.gallons || 0), 0),
);
/**
 * This driver's MPG — a DIFFERENT figure from the fleet's, and labelled as one (M4, D-MPG3).
 *
 * It answers "what did this driver's fills achieve", over odometer spans between their own fills. The
 * fleet number answers "how far did the fleet go on the fuel it bought", from two odometer readings
 * the vendor asserted at the ends of a period. Different miles, different gallons, different edges —
 * so the label says whose figure this is rather than inviting the two to be compared.
 *
 * The arithmetic moved into `computeSubjectMpg`: it sums the spans and recovers each span's real
 * gallons instead of multiplying a stored ratio back out by `gallons` alone, which is the
 * intermediate-gallons bias the plan measured at 1.31–2.41% low.
 */
const driverMpg = computed(() =>
  computeSubjectMpg(
    (txns.value ?? []).map((t) => ({
      miles: t.miles_since_last == null ? null : Number(t.miles_since_last),
      mpg: t.computed_mpg == null ? null : Number(t.computed_mpg),
      gallons: Number(t.gallons || 0),
    })),
  ),
);
const avgMpg = computed(() => driverMpg.value.mpg);
/** The summary card's fuel facts (D-US6). A blank is `null`, so `FactList` draws its em dash. */
const fuelFacts = computed<Fact[]>(() => [
  { label: "Fills", value: txns.value?.length ?? null, numeric: true },
  { label: "Gallons", value: txns.value ? Math.round(totalGallons.value).toLocaleString() : null, numeric: true },
  { key: "mpg", label: "MPG on this driver's fills", value: avgMpg.value != null ? avgMpg.value.toFixed(1) : null, numeric: true },
  { label: "Open anomalies", value: openAnomalies.value, numeric: true },
]);
</script>

<template>
  <div class="space-y-6">
    <BaseCard>
      <FactList :facts="fuelFacts">
        <!-- Why there is no MPG, under the dash: the reason belongs to the figure, not to a tooltip only. -->
        <template #value-mpg="{ fact }">
          <span :title="driverMpg.reason ?? undefined">
            <template v-if="fact.value != null">{{ fact.value }}</template>
            <span v-else class="font-normal text-ink-tertiary">—</span>
          </span>
          <span v-if="driverMpg.reason" class="block text-xs font-normal text-ink-tertiary">{{ driverMpg.reason }}</span>
        </template>
      </FactList>
    </BaseCard>

    <BaseCard>
      <h3 class="mb-3 text-sm font-semibold text-ink">MPG history</h3>
      <QueryState
        compact
        :loading="txnsQuery.isLoading.value"
        :error="txnsQuery.isError.value"
        :retrying="txnsQuery.isFetching.value"
        loading-text="Loading the fills…"
        error-text="Could not load the fills."
        @retry="txnsQuery.refetch()"
      >
        <BaseChart v-if="mpgPoints.length" :config="mpgChart" :height="260" />
        <p v-else class="text-sm text-ink-muted">Not enough valid data to chart MPG yet.</p>
      </QueryState>
    </BaseCard>

    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <div class="space-y-3">
        <h3 class="text-sm font-semibold text-ink">Recent fills</h3>
        <DriverRecentFills
          :fills="recent"
          :loading="txnsQuery.isLoading.value"
          :failed="txnsQuery.isError.value"
          :retrying="txnsQuery.isFetching.value"
          @retry="txnsQuery.refetch()"
        />
      </div>
      <BaseCard padding="none">
        <h3 class="border-b border-edge-subtle px-5 py-3 text-sm font-semibold text-ink">
          Anomalies
        </h3>
        <!-- `isPending`: the read waits on the fills and the detection epoch, and while it is
             disabled `isLoading` is false — which drew "No anomalies" before anything was asked. -->
        <div v-if="anomaliesQuery.isPending.value || anomaliesFailed" class="px-5 py-3">
          <QueryState
            compact
            :loading="!anomaliesFailed"
            :error="anomaliesFailed"
            :retrying="anomaliesRead.isFetching.value || txnsQuery.isFetching.value"
            loading-text="Loading the anomalies…"
            error-text="Could not load the anomalies."
            @retry="retryAnomalies"
          />
        </div>
        <ul v-else class="divide-y divide-edge-subtle text-sm">
          <li
            v-for="a in anomalies ?? []"
            :key="a.id"
            class="flex items-center justify-between px-5 py-2"
          >
            <span class="text-ink-secondary" :title="a.rule_id">{{ a.rule_id }}</span>
            <StatusBadge :status="a.status" />
          </li>
          <li v-if="(anomalies ?? []).length === 0" class="px-5 py-3 text-ink-muted">
            No anomalies.
          </li>
        </ul>
      </BaseCard>
    </div>
  </div>
</template>
