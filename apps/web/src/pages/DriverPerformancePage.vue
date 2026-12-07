<script setup lang="ts">
import {
  AppButton as BaseButton,
  AppIcon,
  AppCard as BaseCard,
  FilterBar,
  TablePagination,
  DataTable,
  DataWorkspace,
  type DataTableColumn,
  sortRows,
  useQueryState,
  SORT_DIRECTIONS,
  useUrlSort,
} from "@silvicom/ui";
import {
  TrophyIcon,
} from "@silvicom/ui/icons";
import { computed, ref, watch } from "vue";
import { DRIVER_PERFORMANCE_QUERY_KEYS, matchesRecordSearch } from "@silvicom/shared";
import { useDriverPerformance, type PerformanceDisplayRow } from "@/features/drivers/useDriverPerformance";
import { useDriverPerformanceWeeksList, useDriverPerformanceWeek } from "@/features/drivers/useDriverPerformanceWeeks";
import PageHeader from "@/components/ui/PageHeader.vue";
import SamsaraFeedLine from "@/components/SamsaraFeedLine.vue";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import { useDriverOptions } from "@/composables/useRosterOptions";
import ReportScopeBar from "@/components/ui/ReportScopeBar.vue";
import { toneClass } from "@/lib/badges";
import { formatDate, formatDateRange } from "@/lib/format";


const PAGE_SIZE = 20;

// The week, the list's filters, its sort and its page live in the URL (D-US2), so reload, a pasted link
// and Back keep the report the reader was looking at. The week is not a closed set this page knows up
// front (frozen weeks arrive from the server), so a hand-edited value is held to the shape of a date
// and anything else reads as the live week.
const qs = useQueryState();
const weekParam = qs.param("week");
const selectedWeek = computed<string | null>(() =>
  /^\d{4}-\d{2}-\d{2}$/.test(weekParam.value) ? weekParam.value : null,
); // null = "This week (live)"
const isLive = computed(() => selectedWeek.value === null);

const live = useDriverPerformance();
const { data: weeksList } = useDriverPerformanceWeeksList();
const selectedWeekRef = computed(() => selectedWeek.value);
const frozen = useDriverPerformanceWeek(selectedWeekRef);

const REASON_LABEL: Record<string, string> = {
  below_min_miles: "Below miles gate",
  below_min_hours: "Below hours gate",
  no_safety: "No safety data",
};

const rows = computed<PerformanceDisplayRow[]>(() => {
  if (isLive.value) return live.data.value?.rows ?? [];
  return (frozen.data.value ?? []).map((r) => ({
    driverId: r.driver_id ?? "",
    driverName: r.driver_name,
    rank: r.rank,
    trailingFinal: r.trailing_final,
    weekFinal: r.week_final,
    isWinner: r.is_winner,
    safetyScore: r.safety_score,
    efficiencyScore: r.efficiency_score,
    idleScore: r.idle_score,
    safetyPct: r.safety_pct,
    efficiencyPct: r.efficiency_pct,
    idlePct: r.idle_pct,
    miles: r.drive_distance_mi,
    driveHours: r.drive_time_hours,
    eligible: r.eligible,
    ineligibleReason: r.ineligible_reason,
  }));
});
const winners = computed(() => rows.value.filter((r) => r.isWinner).slice(0, 3));
const isLoading = computed(() => (isLive.value ? live.isLoading.value : frozen.isLoading.value));
const isError = computed(() => (isLive.value ? live.isError.value : frozen.isError.value));

// Week scopes the whole report; status and search narrow only the driver list.
const weekProxy = computed({
  get: () => selectedWeek.value ?? "",
  set: (v: string) => (weekParam.value = v),
});
const weekOptions = computed(() => [
  { value: "", label: "This week (live)" },
  ...(weeksList.value ?? []).map((w) => ({ value: w.weekStart, label: formatDateRange(w.weekStart, w.weekEnd) })),
]);
const statusOptions = [
  { value: "", label: "All drivers" },
  { value: "eligible", label: "Eligible only" },
  { value: "ineligible", label: "Not ranked" },
];
const statusSel = qs.param("status", statusOptions.map((o) => o.value).filter(Boolean));
const search = qs.param("search");
/**
 * The drivers themselves, by id (`driverPerformanceLinkContract.ts`): ⌘K's "Ana Petrovic → Driver
 * performance" opens on her row, not on every name holding "Ana" (Q-SB5).
 */
const driverIds = computed<string[]>({
  get: () => qs.list(DRIVER_PERFORMANCE_QUERY_KEYS.drivers),
  set: (v) => qs.set({ [DRIVER_PERFORMANCE_QUERY_KEYS.drivers]: v.length ? v.join(",") : undefined }),
});
const driverOptions = useDriverOptions();

const filtered = computed(() => {
  const ids = new Set(driverIds.value);
  let out = rows.value.filter((r) => (!ids.size || ids.has(r.driverId)) && matchesRecordSearch(search.value, { names: [r.driverName] }));
  if (statusSel.value === "eligible") out = out.filter((r) => r.eligible);
  else if (statusSel.value === "ineligible") out = out.filter((r) => !r.eligible);
  return out;
});

// The week is not counted or cleared: it chooses which report this is, not which drivers it lists.
const activeFilterCount = computed(() => [search.value.trim(), driverIds.value.length ? "drivers" : "", statusSel.value].filter(Boolean).length);
function clearFilters(): void {
  qs.set({ search: undefined, [DRIVER_PERFORMANCE_QUERY_KEYS.drivers]: undefined, status: undefined });
}

// Column keys are display groupings, so map each to the underlying row field for sorting.
const sortAccessor = (r: PerformanceDisplayRow, k: string): unknown => {
  switch (k) {
    case "rank": return r.rank;
    case "driverName": return r.driverName;
    case "safety": return r.safetyScore;
    case "efficiency": return r.efficiencyScore;
    case "idling": return r.idleScore;
    case "final": return r.trailingFinal;
    case "exposure": return r.miles;
    case "status": return r.eligible ? 0 : 1;
    default: return (r as unknown as Record<string, unknown>)[k];
  }
};
const sorted = computed(() => (sort.value.key ? sortRows(filtered.value, sort.value, sortAccessor) : filtered.value));

const page = qs.page();
const paged = computed(() => sorted.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
// On the inputs, not on `filtered`: `filtered` also changes when the scores arrive, and watching it
// would throw a pasted `?page=2` away the moment the list loaded (D-US2).
// The driver ids as one string: `qs.list` answers a new array on every URL write, and resetting the page
// is one, so watching the array itself would reset the page forever.
watch([search, () => driverIds.value.join(","), statusSel, selectedWeek], () => (page.value = 1));

const weekLabel = computed(() => {
  if (isLive.value) {
    const v = live.data.value;
    return v ? `${formatDateRange(v.weekStart, v.weekEnd)} · live` : "This week (live)";
  }
  const w = (weeksList.value ?? []).find((x) => x.weekStart === selectedWeek.value);
  return w ? `${formatDateRange(w.weekStart, w.weekEnd)} · final` : formatDate(selectedWeek.value ?? null, "");
});
const methodLabel = computed(() => {
  const m = isLive.value ? live.data.value?.methodUsed : frozen.data.value?.[0]?.method_used;
  return m === "percentile" ? "fleet percentile" : m === "zscore" ? "normalized (z-score)" : m === "raw" ? "raw scores" : "—";
});
const weights = computed(() => live.data.value?.weights ?? { safety: 0.5, efficiency: 0.25, idling: 0.25 });
const trailingWeeks = computed(() => live.data.value?.trailingWeeks ?? 3);

const showInfo = ref(false);
const num = (n: number | null, d = 0) => (n == null ? "—" : n.toFixed(d));
const rankTone = (rank: number | null) => (rank === 1 ? "success" : rank != null && rank <= 3 ? "brand" : "neutral");

// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const columns: DataTableColumn[] = [
  { key: "rank", label: "#", sortable: true, headerClass: "w-12", card: "detail" },
  { key: "driverName", label: "Driver", sortable: true, width: "xl", cellClass: "font-medium text-ink", card: "title" },
  { key: "safety", label: "Safety", sortable: true, numeric: true, width: "md", card: "figure" },
  { key: "efficiency", label: "Efficiency", sortable: true, numeric: true, width: "md", card: "figure" },
  { key: "idling", label: "Idling", sortable: true, numeric: true, width: "md", card: "detail" },
  { key: "final", label: "Final", sortable: true, numeric: true, width: "sm", card: "figure" },
  { key: "exposure", label: "Miles / hrs", sortable: true, numeric: true, width: "md", cellClass: "text-ink-secondary", card: "sentence" },
  { key: "status", label: "Status", sortable: true, width: "md", card: "status" },
];
const { sort, onSort } = useUrlSort(
  qs.param("sort", columns.filter((c) => c.sortable).map((c) => c.key)),
  qs.param("dir", SORT_DIRECTIONS),
);
</script>

<template>
  <div class="space-y-6">
    <PageHeader description="Weekly driver grade combining Samsara safety, Samsara efficiency, and idling discipline. The top 3 each week earn rewards.">
    </PageHeader>

    <!-- SAM-S5: how current the telematics behind this page is, before its numbers are believed.
         The header names its own inputs: Samsara safety, Samsara efficiency, and idling discipline. -->
    <SamsaraFeedLine :feeds="['driver_scores', 'idle']" />

    <ReportScopeBar
      title="Reporting week"
      description="Choose the live week or a frozen reward period."
    >
      <template #control>
        <FilterSelect v-model="weekProxy" label="Week" :options="weekOptions" />
      </template>
    </ReportScopeBar>

    <div class="flex flex-wrap items-center justify-between gap-2">
      <p class="text-sm text-ink-muted">{{ weekLabel }} · ranked on {{ trailingWeeks }}-week trailing average · {{ methodLabel }}</p>
      <BaseButton class="text-sm text-ink-muted underline-offset-2 hover:underline" @click="showInfo = !showInfo">How scoring works</BaseButton>
    </div>

    <div v-if="showInfo" class="rounded-surface border border-edge bg-surface p-4 text-sm text-ink-secondary">
      Each driver's three sub-scores (0–100, higher is better) are ranked across the fleet for the week, then blended
      with the configured weights (safety {{ weights.safety }}, efficiency {{ weights.efficiency }}, idling {{ weights.idling }}).
      Drivers must clear the weekly miles + hours gate to be ranked, and the final rank uses a {{ trailingWeeks }}-week
      trailing average so one lucky week can't win. A week is frozen for rewards a few days after it ends, once Samsara
      data settles.
    </div>

    <div v-if="winners.length" class="grid grid-cols-1 gap-4 sm:grid-cols-3">
      <BaseCard v-for="w in winners" :key="w.driverId" as="div">
        <div class="flex items-center gap-3">
          <span :class="['inline-flex size-9 items-center justify-center rounded-full', toneClass(rankTone(w.rank))]">
            <AppIcon :icon="TrophyIcon" class="size-5" aria-hidden="true" />
          </span>
          <div class="min-w-0">
            <p class="truncate text-sm font-semibold text-ink">{{ w.driverName ?? "—" }}</p>
            <p class="text-xs text-ink-muted">Rank {{ w.rank }} · final {{ num(w.trailingFinal, 1) }}</p>
          </div>
        </div>
        <div class="mt-3 flex justify-between text-xs text-ink-secondary">
          <span>Safety {{ num(w.safetyScore) }}</span>
          <span>Eff {{ num(w.efficiencyScore) }}</span>
          <span>Idle {{ num(w.idleScore) }}</span>
        </div>
      </BaseCard>
    </div>

    <DataWorkspace>
    <FilterBar
      v-model:search="search"
      embedded
      search-placeholder="Search driver…"
      :count="filtered.length"
      count-label="drivers"
      :active-count="activeFilterCount"
      @clear-all="clearFilters"
    >
      <template #filters>
        <FilterSelect v-model="driverIds" label="Drivers" :options="driverOptions" multiple />
        <FilterSelect v-model="statusSel" label="Status" :options="statusOptions" />
      </template>
    </FilterBar>

    <DataTable
      embedded
      :columns="columns"
      :rows="paged"
      row-key="driverId"
      :loading="isLoading"
      :error="isError ? 'Could not load driver performance.' : null"
      :sort="sort"
      empty-text="No driver scores yet. Run “Sync driver scores” on Settings → Data &amp; Sync to pull this week from Samsara."
      @sort="onSort"
    >
      <template #cell-rank="{ row }">
        <span v-if="row.rank" :class="['inline-flex min-w-[1.5rem] justify-center rounded-control px-1 text-xs font-semibold', toneClass(rankTone(row.rank))]">{{ row.rank }}</span>
        <span v-else class="text-ink-tertiary">—</span>
      </template>
      <template #cell-safety="{ row }">
        <span class="text-ink">{{ num(row.safetyScore) }}</span>
        <span v-if="row.safetyPct != null" class="ml-1 text-xs text-ink-muted">· {{ num(row.safetyPct) }}%</span>
      </template>
      <template #cell-efficiency="{ row }">
        <span class="text-ink">{{ num(row.efficiencyScore) }}</span>
        <span v-if="row.efficiencyPct != null" class="ml-1 text-xs text-ink-muted">· {{ num(row.efficiencyPct) }}%</span>
      </template>
      <template #cell-idling="{ row }">
        <span class="text-ink">{{ num(row.idleScore) }}</span>
        <span v-if="row.idlePct != null" class="ml-1 text-xs text-ink-muted">· {{ num(row.idlePct) }}%</span>
      </template>
      <template #cell-final="{ row }">
        <span class="font-semibold text-ink">{{ num(row.trailingFinal, 1) }}</span>
      </template>
      <template #cell-exposure="{ row }">{{ num(row.miles) }} mi · {{ num(row.driveHours) }} h</template>
      <template #cell-status="{ row }">
        <span v-if="row.eligible" :class="['inline-flex rounded-control px-1.5 py-0.5 text-xs', toneClass('success')]">Eligible</span>
        <span v-else :class="['inline-flex rounded-control px-1.5 py-0.5 text-xs', toneClass('neutral')]" :title="row.ineligibleReason ?? ''">{{ REASON_LABEL[row.ineligibleReason ?? ''] ?? 'Not ranked' }}</span>
      </template>
      <template #footer>
        <TablePagination :page="page" :page-size="PAGE_SIZE" :total="filtered.length" @update:page="page = $event" />
      </template>
    </DataTable>
    </DataWorkspace>
  </div>
</template>
