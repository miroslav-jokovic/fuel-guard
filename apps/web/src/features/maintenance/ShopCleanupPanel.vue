<script setup lang="ts">
import { computed, watch } from "vue";
import {
  useQueryState,
  SORT_DIRECTIONS,
  useUrlSort,
  DataWorkspace,
  FilterBar,
  DataTable,
  type DataTableColumn,
  TablePagination,
  sortRows,
  AppButton,
} from "@silvicom/ui";
import { daysSince, FLEETPAL_CLEANUP_PROBLEMS, matchesRecordSearch, shopDayOf, todayInZone, type FleetpalCleanupDto } from "@silvicom/shared";
import { useFleetpalCleanupQuery } from "@/features/maintenance/useShopBacklog";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import { useOrgTimezone } from "@/composables/useOrgTimezone";
import { formatDate } from "@/lib/format";
import WorkOrderDrawer from "@/components/WorkOrderDrawer.vue";
import { CLEANUP_WORDS } from "./shopOverview";

/**
 * FleetPal cleanup — work orders whose FleetPal record is unfinished (`FleetpalCleanupDto` says which
 * two problems, and why a trailer's missing odometer is not one). Audit of 2026-11-28: 90 orders done
 * but never closed and 31 with no description, so the Work orders tab and every truck's history
 * printed "Work order" for repairs nobody could identify, and FleetPal counted finished repairs as
 * still in the shop.
 *
 * ── A TO-DO LIST FOR WHOEVER RUNS FLEETPAL, NOT A REPAIR SCREEN ──────────────────────────────
 * Read-only, like every FleetPal list here (D-INV10): the fix is made in FleetPal, and the row leaves
 * this list at the next sync. Each row says what to do in its own words. A row opens the same work
 * order drawer the Work orders tab does (`?wo=`), so the reference number to look up is one click away.
 * One table, filtered by problem rather than one table per problem (contract §9 rule 9).
 */

const PAGE_SIZE = 20;

const PROBLEM_OPTIONS = [
  { value: "", label: "Every problem" },
  ...FLEETPAL_CLEANUP_PROBLEMS.map((p) => ({ value: p, label: CLEANUP_WORDS[p].label })),
];

const qs = useQueryState();
const search = qs.param("search");
const problem = qs.param("problem", PROBLEM_OPTIONS.map((o) => o.value));
const openId = qs.param("wo");
const activeFilterCount = computed(() => [search.value.trim(), problem.value].filter(Boolean).length);

const { zone } = useOrgTimezone();
const cleanup = useFleetpalCleanupQuery();

type Row = FleetpalCleanupDto & { key: string; problemLabel: string; fix: string; sinceDay: string | null; waiting: number | null };
const rows = computed<Row[]>(() => {
  const today = todayInZone(new Date(), zone.value);
  const all = (cleanup.data.value ?? []).map((r) => ({
    ...r,
    key: `${r.workOrderId}:${r.problem}`,
    problemLabel: CLEANUP_WORDS[r.problem].label,
    fix: CLEANUP_WORDS[r.problem].fix,
    sinceDay: r.since ? shopDayOf(r.since, zone.value) : null,
    waiting: r.since ? daysSince(r.since, today, zone.value) : null,
  }));
  const found = all.filter(
    (r) =>
      (!problem.value || r.problem === problem.value) &&
      matchesRecordSearch(search.value, { names: [r.description], units: [r.unitNumber], ids: [r.referenceNumber] }),
  );
  return sortRows(found, sort.value);
});

const page = qs.page();
const pageRows = computed(() => rows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));

const COLUMNS: DataTableColumn[] = [
  { key: "referenceNumber", label: "Work order", card: "none", sortable: true, cellClass: "font-medium text-ink", width: "md" },
  { key: "unitNumber", label: "Unit", card: "title", sortable: true, cellClass: "text-ink-secondary", width: "sm" },
  { key: "problemLabel", label: "Problem", card: "meta", sortable: true, width: "md" },
  { key: "fix", label: "What to do in FleetPal", card: "sentence" },
  { key: "sinceDay", label: "Since", card: "none", sortable: true, width: "sm" },
  { key: "waiting", label: "Waiting", card: "none", sortable: true, numeric: true, width: "sm" },
];
const { sort, onSort } = useUrlSort(
  qs.param("sort", COLUMNS.filter((c) => c.sortable).map((c) => c.key)),
  qs.param("dir", SORT_DIRECTIONS),
);
watch([search, problem, () => sort.value.key, () => sort.value.dir], () => (page.value = 1));
</script>

<template>
  <div class="space-y-4">
    <p class="text-sm text-ink-tertiary">
      FleetPal records the shop still has to finish. Fix each one in FleetPal and it leaves this list at the next sync.
    </p>

    <DataWorkspace>
      <FilterBar
        v-model:search="search"
        embedded
        search-placeholder="Search work order or unit…"
        :count="rows.length"
        count-label="records to finish"
        :active-count="activeFilterCount"
        @clear-all="qs.set({ search: undefined, problem: undefined })"
      >
        <template #filters>
          <FilterSelect v-model="problem" label="Problem" :options="PROBLEM_OPTIONS" />
        </template>
      </FilterBar>

      <DataTable
        embedded
        :columns="COLUMNS"
        :rows="pageRows"
        row-key="key"
        :loading="cleanup.isLoading.value"
        :error="cleanup.isError.value ? 'Could not load the FleetPal records to finish.' : null"
        :sort="sort"
        :row-class="() => 'cursor-pointer'"
        @sort="onSort"
        @row-click="(r: Row) => (openId = r.workOrderId)"
        @retry="() => cleanup.refetch()"
      >
        <template #cell-referenceNumber="{ row, value }">
          <AppButton variant="link" @click.stop="openId = row.workOrderId">{{ value ?? "Work order" }}</AppButton>
        </template>
        <template #cell-unitNumber="{ value }">{{ value ?? "—" }}</template>
        <template #cell-sinceDay="{ value }">{{ value ? formatDate(value) : "—" }}</template>
        <template #cell-waiting="{ value }">
          <span v-if="value == null" class="text-ink-tertiary">—</span>
          <span v-else>{{ value === 1 ? "1 day" : `${value} days` }}</span>
        </template>
        <template #empty>
          <p v-if="search || problem">Nothing to finish matches that.</p>
          <p v-else>Nothing to finish. Every FleetPal work order is closed when it's done and has a description.</p>
        </template>
        <template #footer>
          <TablePagination :page="page" :page-size="PAGE_SIZE" :total="rows.length" @update:page="page = $event" />
        </template>
      </DataTable>
    </DataWorkspace>
    <WorkOrderDrawer :id="openId || null" @close="openId = ''" />
  </div>
</template>
