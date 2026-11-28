<script setup lang="ts">
/**
 * The Fuel Log's `Source records` tab — every line of the EFS transaction feed,
 * exactly as received (FUEL-C2, D-FUI1/D-FUI2).
 *
 * ── WHAT THIS IS AND WHY IT SURVIVED THE MERGE ──────────────────────────────────────────────────
 * This was `/transactions`, a top-level nav item beside Fuel Log — two pages over the same fills,
 * one enriched and one raw, and a reader had to already know which was which. D-FUI2 makes the
 * DRAWER on a fill the normal path to its raw line; this tab remains for the case a drawer cannot
 * serve, which is the reconciliation one: an EFS line with no fill behind it has no row to hang off.
 *
 * The body below is the old page's, moved rather than rewritten — the columns, the facets and the
 * faithful `tran_date`/`tran_time` rendering are unchanged, so a controller reconciling an invoice
 * sees the same table they always did. What changed is where the window and the truck come from.
 *
 * ⚠ **This tab is behind the fuel section (`canView("fuel")`), and the shell is what checks it.**
 * `/transactions` was catalogued as `section("fuel")` while `/fuel-log` is `always`, so merging the
 * two without a gate would hand every EFS line to a recruiter. The tab strip is built from the same
 * matrix the surface catalogue reads; see `FuelLogPage.vue`.
 */
import { FUEL_LOG_QUERY_KEYS } from "@silvicom/shared";
import { ref, computed, watch } from "vue";
import { useEfsTransactions, useEfsFacets, useEfsRowCoverage, EFS_PAGE_SIZE, type EfsFilters } from "./useEfsData";
import DateRangeFilter from "@/components/DateRangeFilter.vue";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import {
  FilterBar,
  type FilterChip,
  DataTable,
  type DataTableColumn,
  DataWorkspace,
  TablePagination,
  useUrlSort,
  SORT_DIRECTIONS,
} from "@silvicom/ui";
import FeedFreshnessLine from "@/components/FeedFreshnessLine.vue";
import RowCoverageLine from "@/components/RowCoverageLine.vue";
import { efsTime, businessDate, FUEL_LOG_DATES_NOTE } from "@/lib/stationTime";
import { useUnitOptions } from "./unitFilter";
import ExportButton from "@/components/ExportButton.vue";
import { fuelLogExportTarget } from "./fuelLogExport";
import type { FuelLogSharedFilters } from "./useFuelLogFilters";

const props = defineProps<{ shared: FuelLogSharedFilters }>();

/**
 * The facets this tab alone owns, each its own URL parameter (FUEL-C3, D-FUI8).
 *
 * They are NOT shared with the other two tabs and the tab switch clears them, for the reason
 * `useFuelLogFilters`' header gives: `driver` is a name here and a driver ID on the fills tab, and
 * `sort` names a column of `efs_transactions` that does not exist on `declined_transactions`.
 */
const search = props.shared.facet("search");
const item = props.shared.facet("item");
const state = props.shared.facet(FUEL_LOG_QUERY_KEYS.state);
const driver = props.shared.facet("driver");

/**
 * ⚠ The sortable columns, as the vocabulary a forwarded link is checked against. Every other facet
 * on this tab fails safe on an unknown value — an empty list, with the chip saying why. A sort key
 * does not: it reaches PostgREST's `.order()`, so an unrecognised one is an error state rather than
 * an empty one. Kept beside the column list below, which is the only other place these names appear.
 */
const SORTABLE = ["unit", "tran_date", "driver_name", "odometer", "qty", "amt"] as const;
const sortKey = props.shared.facet("sort", SORTABLE);
const sortDir = props.shared.facet("dir", SORT_DIRECTIONS);
const { sort, onSort } = useUrlSort(sortKey, sortDir);

const filters = computed<EfsFilters>(() => ({
  search: search.value || undefined,
  item: item.value || undefined,
  state: state.value || undefined,
  driver: driver.value || undefined,
  sortKey: sortKey.value || undefined,
  sortDir: sortDir.value === "desc" ? "desc" : "asc",
  units: props.shared.units.value,
  from: props.shared.from.value,
  to: props.shared.to.value,
}));

const page = ref(1);
// Deep, because `filters` is rebuilt on every change to any of them — a reader who narrows the
// window while on page 7 must not be left looking at a page that no longer exists.
watch(filters, () => (page.value = 1), { deep: true });

const { data, isLoading, isError, refetch, isFetching } = useEfsTransactions(filters, page);

const unitOptions = useUnitOptions();

const { data: facets } = useEfsFacets();

// FUEL-T5. The filter bar below says how many rows there are; this says how many of them reach a
// truck, which is what every per-unit figure in this section silently depends on.
const { data: coverage } = useEfsRowCoverage("transactions", filters);

/** The shared half, proxied for the controls that write it back to the URL. */
const unit = computed<string[]>({
  get: () => props.shared.units.value,
  set: (v) => props.shared.setUnits(v),
});
const setFrom = (v: string | undefined) => props.shared.setFrom(v);
const setTo = (v: string | undefined) => props.shared.setTo(v);

const withAll = (label: string, vals: string[] = []) => [
  { value: "", label },
  ...vals.map((v) => ({ value: v, label: v })),
];
const itemOptions = computed(() => withAll("All items", facets.value?.txnItems));
const stateOptions = computed(() => withAll("All states", facets.value?.txnStates));
const driverOptions = computed(() => withAll("All drivers", facets.value?.txnDrivers));

// Chips surface only the popover (secondary) filters — the inline triggers
// already display their own active value.
const chips = computed<FilterChip[]>(() => {
  const out: FilterChip[] = [];
  if (state.value) out.push({ key: "state", label: "State", value: state.value });
  if (driver.value) out.push({ key: "driver", label: "Driver", value: driver.value });
  return out;
});
const moreCount = computed(() => (state.value ? 1 : 0) + (driver.value ? 1 : 0));
function removeChip(key: string) {
  if (key === "state") state.value = "";
  if (key === "driver") driver.value = "";
}
/**
 * Clears BOTH halves: a reader pressing "Clear filters" means the screen, not this component's share
 * of it. The sort is deliberately kept — it is how the list is ordered, not how it is narrowed, and
 * a clear that also reshuffled the rows reads as the button doing too much. Every assignment here is
 * one `set` in the same tick, which `useQueryState`'s buffer coalesces into one navigation.
 */
/**
 * What `clearAll` would undo, counted the way FilterBar reads it: the unit list is one filter however
 * many trucks it holds, and the window is one however many ends it has.
 */
const activeFilterCount = computed(
  () =>
    [search.value, item.value, state.value, driver.value].filter(Boolean).length +
    (props.shared.units.value.length ? 1 : 0) +
    (props.shared.from.value || props.shared.to.value ? 1 : 0),
);
function clearAll() {
  search.value = "";
  item.value = "";
  state.value = "";
  driver.value = "";
  props.shared.clear();
}

/** FUEL-P2 — this screen as a file, from the parameters the address bar holds. */
const exportTarget = computed(() =>
  fuelLogExportTarget({
    dataset: "source",
    from: props.shared.from.value,
    to: props.shared.to.value,
    units: props.shared.units.value,
    facets: { item: item.value, state: state.value, driver: driver.value, search: search.value },
  }),
);

const rows = computed(() => data.value?.rows ?? []);
const total = computed(() => data.value?.total ?? 0);
// Consistent numeric formatting: thousands separators, "—" for null. Money shows 2 decimals.
const fmtNum = (v: number | null) => (v == null ? "—" : v.toLocaleString());
const fmtMoney = (v: number | null) => (v == null ? "—" : v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const columns: DataTableColumn[] = [
  {
    key: "unit",
    label: "Unit",
    sortable: true,
    width: "sm",
    card: "title",
  },
  { key: "tran_date", label: "Tran Date", sortable: true, width: "md", cellClass: "text-ink-secondary", card: "meta" },
  { key: "tran_time", label: "Time", width: "sm", cellClass: "text-ink-secondary", card: "detail" },
  { key: "card_num", label: "Card #", width: "md", cellClass: "text-ink-secondary", card: "detail" },
  { key: "invoice", label: "Invoice", width: "sm", cellClass: "text-ink-secondary", card: "detail" },
  { key: "driver_name", label: "Driver", sortable: true, width: "lg", cellClass: "text-ink-secondary", card: "sentence" },
  { key: "odometer", label: "Odometer", sortable: true, numeric: true, width: "md", cellClass: "text-ink-secondary", card: "figure" },
  { key: "location_name", label: "Location", width: "xl", cellClass: "text-ink-secondary", card: "sentence" },
  { key: "city", label: "City", width: "md", cellClass: "text-ink-secondary", card: "detail" },
  { key: "state", label: "State", width: "xs", cellClass: "text-ink-secondary", card: "sentence" },
  { key: "item", label: "Item", width: "sm", cellClass: "text-ink-secondary", card: "detail" },
  { key: "unit_price", label: "Unit Price", numeric: true, width: "md", cellClass: "text-ink-secondary", card: "figure" },
  { key: "qty", label: "Qty", sortable: true, numeric: true, width: "xs", cellClass: "text-ink-secondary", card: "figure" },
  { key: "amt", label: "Amt", sortable: true, numeric: true, width: "sm", cellClass: "text-ink-secondary", card: "meta" },
  { key: "fees", label: "Fees", numeric: true, width: "xs", cellClass: "text-ink-secondary", card: "detail" },
  { key: "db", label: "DB", width: "xs", cellClass: "text-ink-secondary", card: "detail" },
  { key: "currency", label: "Currency", width: "sm", cellClass: "text-ink-secondary", card: "detail" },
];
</script>

<template>
  <div class="space-y-6">
    <!-- A7 / FUEL-T5. These rows are EFS's own, so this tab cannot show a wrong one — only a
         missing one, and a stopped poller reads exactly like a quiet week. Above the filters, where
         a reader meets it before drawing a conclusion from a short list. -->
    <!-- The window travels with the line: a hole is worth naming where the reader is looking. -->
    <FeedFreshnessLine feed="posted" :from="props.shared.from.value" :to="props.shared.to.value" />

    <!-- FUEL-T5. Arrival, then composition: the line above says whether the list is short, this one
         says how much of what is here can be reached by a unit filter or a per-truck total. -->
    <RowCoverageLine :coverage="coverage" />

    <DataWorkspace>
    <FilterBar
      v-model:search="search"
      embedded
      search-placeholder="Search driver, location, card, invoice…"
      :count="total"
      count-label="transactions"
      :chips="chips"
      :more-count="moreCount"
      :active-count="activeFilterCount"
      @remove="removeChip"
      @clear-all="clearAll"
    >
      <template #filters>
        <FilterSelect v-model="unit" label="Unit" :options="unitOptions" multiple />
        <FilterSelect v-model="item" label="Item" :options="itemOptions" />
        <DateRangeFilter :from="shared.from.value" :to="shared.to.value" @update:from="setFrom" @update:to="setTo" />
      </template>
      <template #more>
        <FilterSelect v-model="state" label="State" :options="stateOptions" block />
        <FilterSelect v-model="driver" label="Driver" :options="driverOptions" block />
      </template>
      <template #actions>
        <ExportButton
          :href="exportTarget.href"
          :filename="exportTarget.filename"
          :scope="exportTarget.scope"
          :disabled="total === 0"
        />
      </template>
    </FilterBar>

    <!-- D-FUI11: one date contract, and each control says which day it means. Since 10b (Q-F5) all three
         tabs mean EFS's Central day, so they say it in the one shared sentence. -->
    <p class="-mt-3 text-xs text-ink-tertiary">{{ FUEL_LOG_DATES_NOTE }}</p>

    <DataTable
      embedded
      :columns="columns"
      :rows="rows"
      row-key="id"
      dense
      :loading="isLoading"
      :error="isError ? 'Could not load the transactions.' : null"
      :retrying="isFetching"
      :sort="sort"
      pin-first-column
      empty-text="No transactions match — adjust the filters, or use Backfill EFS reports in the page header."
      @sort="onSort"
      @retry="refetch"
    >
      <template #cell-tran_date="{ row }">{{ businessDate(row.tran_date) }}</template>
      <template #cell-tran_time="{ row }">{{ row.tran_time || efsTime(row.fueled_at) }}</template>
      <template #cell-odometer="{ row }">{{ fmtNum(row.odometer) }}</template>
      <template #cell-unit_price="{ row }">{{ fmtMoney(row.unit_price) }}</template>
      <template #cell-qty="{ row }">{{ fmtNum(row.qty) }}</template>
      <template #cell-amt="{ row }">{{ fmtMoney(row.amt) }}</template>
      <template #cell-fees="{ row }">{{ fmtMoney(row.fees) }}</template>
      <template #footer>
        <TablePagination
          :page="page"
          :page-size="EFS_PAGE_SIZE"
          :total="total"
          :loading="isFetching"
          @update:page="page = $event"
        />
      </template>
    </DataTable>
    </DataWorkspace>
  </div>
</template>
