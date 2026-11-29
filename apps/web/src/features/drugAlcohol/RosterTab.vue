<script setup lang="ts">
import { computed } from "vue";
import type { ProgramPerson } from "@silvicom/shared";
import { DataTable, type DataTableColumn, DataWorkspace, FilterBar, TablePagination, useQueryState } from "@silvicom/ui";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import ListIntro from "@/features/drugAlcohol/ListIntro.vue";
import PersonCell from "@/features/drugAlcohol/PersonCell.vue";
import { useProgramList } from "@/features/drugAlcohol/useProgramList";

/**
 * Roster check — the two roster violations on Safety › Drug & Alcohol (MEDSTOP-PLAN.md §7A.3): an
 * active DOT driver missing from Med-Stop's random pool, and a pool member who no longer drives here.
 * One workspace, Show choosing the list (Results' pattern), so "Clear filters" keeps it. Each person
 * links to the driver page when we hold the driver.
 */
const props = defineProps<{ notInPool: ProgramPerson[]; leftButInPool: ProgramPerson[] }>();
const emit = defineEmits<{ shown: [count: number | null] }>();

const LISTS = {
  missing: {
    label: "Not in the pool",
    why: "Every active DOT driver must be in the random pool (49 CFR 382.305). Add each one in Med-Stop, or end their employment here if they no longer drive.",
    empty: "Every active driver is in Med-Stop's pool.",
  },
  left: {
    label: "No longer driving",
    why: "Med-Stop can still select these people. Terminate them in Med-Stop. A name with no link is someone Med-Stop lists that no driver here matches.",
    empty: "Med-Stop's pool holds no one who has left.",
  },
} as const;

const qs = useQueryState("roster");
/**
 * Show is a choice of WHICH list, and the list the tab opens on is its "" choice — the one FilterSelect
 * draws as "no filter", with no ✕. Until 2026-11-10 the opening list was a named value, so the ✕ beside
 * it wrote "" and `LISTS[""]` was undefined: clicking ✕ on Show crashed the page (owner, Results).
 */
const show = qs.param("show", ["left"], "");
const list = computed(() => (show.value === "left" ? LISTS.left : LISTS.missing));
const showOptions = computed(() => [
  { value: "", label: `${LISTS.missing.label} (${props.notInPool.length})` },
  { value: "left", label: `${LISTS.left.label} (${props.leftButInPool.length})` },
]);
// "A name with no link" (above) is the question this answers: is there a driver here to act on?
const MATCH = { matched: "Matched to a driver", unmatched: "No driver here" } as const;
const match = qs.param("match", Object.keys(MATCH));
const matchOptions = Object.entries(MATCH).map(([value, label]) => ({ value, label }));

const columns: DataTableColumn[] = [{ key: "name", label: "Driver", sortable: true, cellClass: "font-medium text-ink", card: "title" }];
const tableRows = computed(() =>
  (show.value === "left" ? props.leftButInPool : props.notInPool).map((p) => ({ ...p, key: p.driverId ?? p.medstopId ?? p.name })),
);
const { search, page, sort, onSort, filtered, pageRows, activeCount, clearAll, pageSize } = useProgramList({
  scope: "roster",
  qs,
  rows: tableRows,
  columns,
  text: (r) => [r.name],
  narrow: (r) => !match.value || (match.value === "matched") === Boolean(r.driverId),
  filters: () => ({ match: match.value }),
  showMoved: () => show.value !== "",
  onShown: (n) => emit("shown", n),
});
</script>

<template>
  <div class="space-y-3">
    <ListIntro :text="list.why" />
    <DataWorkspace>
      <FilterBar
        v-model:search="search"
        embedded
        search-placeholder="Search name…"
        :count="filtered.length"
        count-label="people"
        :active-count="activeCount"
        @clear-all="clearAll"
      >
        <template #filters>
          <FilterSelect v-model="show" label="Show" :options="showOptions" />
          <FilterSelect v-model="match" label="Driver record" :options="matchOptions" />
        </template>
      </FilterBar>
      <DataTable
        embedded
        :columns="columns"
        :rows="pageRows"
        row-key="key"
        :sort="sort"
        :empty-text="activeCount ? 'No one matches that.' : list.empty"
        @sort="onSort"
      >
        <template #cell-name="{ row }">
          <PersonCell :person="row as ProgramPerson" />
        </template>
        <template #footer>
          <TablePagination :page="page" :page-size="pageSize" :total="filtered.length" @update:page="page = $event" />
        </template>
      </DataTable>
    </DataWorkspace>
  </div>
</template>
