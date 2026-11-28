<script setup lang="ts">
/**
 * The Fuel Log's `Declines` tab — declined fuel-card attempts, from the EFS reject feed
 * (FUEL-C2, D-FUI1).
 *
 * ── WHY IT IS A TAB OF THE FUEL LOG AND NOT A PAGE ──────────────────────────────────────────────
 * This was `/rejections`, and it answers a question the fills list cannot: what was ATTEMPTED and
 * refused. That is the same truck, the same card and the same week as the fill above it, and reading
 * the two required leaving one page for another with a different window control and a different idea
 * of what a day is. Under one window and one truck filter, "what did 654 do in August" is one screen.
 *
 * Everything below is the old page's, moved rather than rewritten: the Central-time rendering, the
 * driver-source note, the card-assignment drawer, the decline drill-down and the rescore action.
 *
 * ⚠ **Gated on `canView("fuel")` by the shell.** `/rejections` was catalogued `section("fuel")` and
 * `/fuel-log` is `always`; a merge without the gate would hand a fraud signal to a recruiter.
 */
import { ref, computed, watch } from "vue";
import { useDeclinedTransactions, useEfsFacets, useEfsRowCoverage, EFS_PAGE_SIZE, type EfsFilters } from "./useEfsData";
import { plainDeclineReason, FUEL_LOG_DECLINE_RISKS, FUEL_LOG_QUERY_KEYS, type DeclinedTransactionRow } from "@silvicom/shared";
import { rejectDateTime, stationLocalNote, FUEL_LOG_DATES_NOTE } from "@/lib/stationTime";
import { useVehiclesQuery } from "@/composables/useVehicles";
import DateRangeFilter from "@/components/DateRangeFilter.vue";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import {
  FilterBar,
  type FilterChip,
  DataTable,
  type DataTableColumn,
  AppButton as BaseButton,
  TablePagination,
  FactList,
  type Fact,
  useUrlSort,
  SORT_DIRECTIONS,
  DataWorkspace,
} from "@silvicom/ui";
import FeedFreshnessLine from "@/components/FeedFreshnessLine.vue";
import RowCoverageLine from "@/components/RowCoverageLine.vue";
import SlideOver from "@/components/SlideOver.vue";
import { apiFetch } from "@/lib/api";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import { BADGE_BASE, suspicionTone, toneClass } from "@/lib/badges";
import { useCardAssignments, maskCardRef } from "@/composables/useCardAssignments";
import { useUnitOptions } from "./unitFilter";
import ExportButton from "@/components/ExportButton.vue";
import { fuelLogExportTarget } from "./fuelLogExport";
import type { FuelLogSharedFilters } from "./useFuelLogFilters";

const props = defineProps<{ shared: FuelLogSharedFilters }>();

const session = useSessionStore();
const toast = useToastStore();

/**
 * The facets this tab alone owns, each its own URL parameter (FUEL-C3, D-FUI8). Not shared with the
 * other two tabs, and cleared when the tab changes, for the reason in `useFuelLogFilters`' header:
 * `driver` here is a NAME derived from the card while the fills tab's is a driver ID, and `sort`
 * names a column of `declined_transactions` that `fuel_transactions` does not have.
 *
 * `risk` and `error` are shorter than the field names they set, because these are the parameters a
 * reader pastes into a ticket — `?risk=alert&error=51` says what it does.
 */
const suspicion = props.shared.facet(FUEL_LOG_QUERY_KEYS.risk, FUEL_LOG_DECLINE_RISKS);
const search = props.shared.facet("search");
const errorCode = props.shared.facet("error");
const stateF = props.shared.facet(FUEL_LOG_QUERY_KEYS.state);
const driver = props.shared.facet("driver");
const policy = props.shared.facet("policy");

/**
 * ⚠ The sortable columns, as the vocabulary a forwarded link is checked against. Every other facet
 * here fails safe on an unknown value — an empty list, with the chip saying why. A sort key does
 * not: it reaches PostgREST's `.order()`, so an unrecognised one is an error state rather than an
 * empty one. `fueled_at` off the fills tab is exactly the value this refuses.
 */
const SORTABLE = ["unit", "suspicion_level", "declined_at", "driver_name", "state", "error_code"] as const;
const sortKey = props.shared.facet("sort", SORTABLE);
const sortDir = props.shared.facet("dir", SORT_DIRECTIONS);
const { sort, onSort } = useUrlSort(sortKey, sortDir);

const filters = computed<EfsFilters>(() => ({
  suspicion: suspicion.value || undefined,
  search: search.value || undefined,
  errorCode: errorCode.value || undefined,
  state: stateF.value || undefined,
  driver: driver.value || undefined,
  policy: policy.value || undefined,
  sortKey: sortKey.value || undefined,
  sortDir: sortDir.value === "desc" ? "desc" : "asc",
  units: props.shared.units.value,
  from: props.shared.from.value,
  to: props.shared.to.value,
}));

const page = ref(1);
watch(filters, () => (page.value = 1), { deep: true });

const { data, isLoading, isError, refetch, isFetching } = useDeclinedTransactions(filters, page);

const { data: vehicles } = useVehiclesQuery();
const unitOptions = useUnitOptions();

const { data: facets } = useEfsFacets();

// FUEL-T5. `declined_transactions.vehicle_id` already IS the attribution fact — see the composable's
// header for why this needed no migration and the plan expected one.
const { data: coverage } = useEfsRowCoverage("rejections", filters);

// WP2 — read-only card→truck assignments (the ground truth the decline scorer uses).
const cardsOpen = ref(false);
const { data: cardRows } = useCardAssignments();
const unitByVehicleId = computed(() => new Map((vehicles.value ?? []).map((v) => [v.id, v.unit_number])));
const cardList = computed(() =>
  (cardRows.value ?? []).map((c) => ({
    id: c.id,
    card: maskCardRef(c.card_ref, c.card_last4),
    unit: c.vehicle_id ? (unitByVehicleId.value.get(c.vehicle_id) ?? "?") : null,
    source: c.assignment_source ?? "manual",
    updated: c.updated_at,
  })),
);

// D-US4: the drawer's table is a DataTable like every other; an unassigned card's blank truck renders as its em dash.
// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const cardColumns: DataTableColumn[] = [
  { key: "card", label: "Card", cellClass: "font-mono text-ink", card: "title" },
  { key: "unit", label: "Assigned truck", cellClass: "text-ink", card: "sentence" },
  { key: "source", label: "Source", card: "status" },
];

/** The shared half, proxied for the controls that write it back to the URL. */
const unit = computed<string[]>({
  get: () => props.shared.units.value,
  set: (v) => props.shared.setUnits(v),
});
const setFrom = (v: string | undefined) => props.shared.setFrom(v);
const setTo = (v: string | undefined) => props.shared.setTo(v);

const suspicionOptions = [
  { value: "", label: "All risk levels" },
  { value: "alert", label: "Alert" },
  { value: "review", label: "Review" },
  { value: "clear", label: "Clear" },
];
const withAll = (label: string, vals: string[] = []) => [
  { value: "", label },
  ...vals.map((v) => ({ value: v, label: v })),
];
const errorOptions = computed(() => [
  { value: "", label: "All reasons" },
  ...(facets.value?.rejErrorCodes ?? []).map((e) => ({ value: e.code, label: e.label })),
]);
const stateOptions = computed(() => withAll("All states", facets.value?.rejStates));
const driverOptions = computed(() => withAll("All drivers", facets.value?.rejDrivers));
const policyOptions = computed(() => withAll("All policies", facets.value?.rejPolicies));

// Chips surface only the popover (secondary) filters — the inline triggers
// already display their own active value.
const chips = computed<FilterChip[]>(() => {
  const out: FilterChip[] = [];
  if (stateF.value) out.push({ key: "state", label: "State", value: stateF.value });
  if (driver.value) out.push({ key: "driver", label: "Driver", value: driver.value });
  if (policy.value) out.push({ key: "policy", label: "Policy", value: policy.value });
  return out;
});
const moreCount = computed(
  () => (stateF.value ? 1 : 0) + (driver.value ? 1 : 0) + (policy.value ? 1 : 0),
);
function removeChip(key: string) {
  if (key === "state") stateF.value = "";
  if (key === "driver") driver.value = "";
  if (key === "policy") policy.value = "";
}
/**
 * Clears BOTH halves: "Clear filters" means the screen, not this component's share of it. The sort
 * stays — it is how the list is ordered, not how it is narrowed. Every assignment is one `set` in
 * the same tick, which `useQueryState`'s buffer coalesces into one navigation.
 */
/**
 * What `clearAll` would undo, counted the way FilterBar reads it: the unit list is one filter however
 * many trucks it holds, and the window is one however many ends it has.
 */
const activeFilterCount = computed(
  () =>
    [suspicion.value, search.value, errorCode.value, stateF.value, driver.value, policy.value].filter(Boolean).length +
    (props.shared.units.value.length ? 1 : 0) +
    (props.shared.from.value || props.shared.to.value ? 1 : 0),
);
function clearAll() {
  suspicion.value = "";
  search.value = "";
  errorCode.value = "";
  stateF.value = "";
  driver.value = "";
  policy.value = "";
  props.shared.clear();
}

/** FUEL-P2 — this screen as a file, from the parameters the address bar holds. */
const exportTarget = computed(() =>
  fuelLogExportTarget({
    dataset: "declines",
    from: props.shared.from.value,
    to: props.shared.to.value,
    units: props.shared.units.value,
    facets: {
      risk: suspicion.value, error: errorCode.value, state: stateF.value,
      driver: driver.value, policy: policy.value, search: search.value,
    },
  }),
);

const rows = computed(() => data.value?.rows ?? []);
const total = computed(() => data.value?.total ?? 0);
// Show declined times in the station's local timezone (matches the EFS report), not the browser's.
// 2026-08: declines render in the zone the EFS reject report PRINTS (Central) so the page matches
// the printout — the same principle the source-records tab follows with its faithful tran_time column.
const fmt = (iso: string | null, _state: string | null) => rejectDateTime(iso);

// The EFS reject feed carries NO driver — verified against the live getTranRejects operation on
// 2026-08-12: 110 records, ten fields, no driverName/driverId. So a name in this column is DERIVED
// from the card (migration 0182 records which source), and the UI has to say so: a decline is
// exactly the case where the card may not be with its assigned driver, and that gap is the fraud
// signal this tab exists to surface. An unmarked name would read as evidence of presence.
const DRIVER_SOURCE_NOTE: Record<string, string> = {
  efs_report: "As EFS reported it.",
  card_mirror: "The driver this card is assigned to in EFS. NOT proof this person was at the pump.",
  posted_history: "Derived from approved fills on this same card. NOT proof this person was at the pump.",
};
const driverNote = (row: DeclinedTransactionRow): string =>
  DRIVER_SOURCE_NOTE[row.driver_name_source ?? ""] ?? "";

// Row drill-down: click a decline to inspect its full details + why it was flagged.
const selectedRow = ref<DeclinedTransactionRow | null>(null);
/** The drill-down's facts (D-US6). A field EFS left empty is a blank, so FactList draws its dash. */
const selectedFacts = computed<Fact[]>(() => {
  const r = selectedRow.value;
  if (!r) return [];
  return [
    { key: "driver", label: "Driver", value: r.driver_name || null },
    { label: "Card #", value: r.card_ref || null },
    { label: "Invoice", value: r.invoice || null },
    { label: "Location", value: r.location_text || null },
    { label: "City", value: r.city || null },
    { label: "State", value: r.state || null },
    { key: "import", label: "Import ID", value: r.import_id || null },
  ];
});

const rescoring = ref(false);
async function rescore() {
  rescoring.value = true;
  const res = await apiFetch("/api/transactions/rescore-declined", { method: "POST" });
  rescoring.value = false;
  if (res.ok) toast.success("Recheck started", "Each declined attempt is checked again. Refresh in a minute.");
  else if (res.status === 409) toast.info("Already running", "A recheck is already running. Refresh in a moment.");
  else toast.error("Could not start the recheck", res.error?.message);
}

const columns: DataTableColumn[] = [
  {
    key: "unit",
    label: "Unit",
    sortable: true,
    width: "sm",
    card: "title",
  },
  { key: "suspicion_level", label: "Risk", sortable: true, width: "sm", card: "status" },
  { key: "declined_at", label: "Date / Time", sortable: true, width: "lg", cellClass: "text-ink-secondary", card: "meta" },
  { key: "card_ref", label: "Card #", width: "md", cellClass: "text-ink-secondary", card: "figure" },
  { key: "invoice", label: "Invoice", width: "sm", cellClass: "text-ink-secondary", card: "detail" },
  { key: "driver_name", label: "Driver", sortable: true, width: "lg", cellClass: "text-ink-secondary", card: "sentence" },
  { key: "location_text", label: "Location", width: "xl", cellClass: "text-ink-secondary", card: "detail" },
  { key: "city", label: "City", width: "md", cellClass: "text-ink-secondary", card: "detail" },
  { key: "state", label: "State", sortable: true, width: "xs", cellClass: "text-ink-secondary", card: "figure" },
  { key: "error_code", label: "Code", sortable: true, width: "sm", card: "figure" },
  { key: "error_description", label: "Reason", width: "xl", cellClass: "max-w-md truncate text-ink-secondary", card: "sentence" },
  { key: "policy_name", label: "Policy", width: "md", cellClass: "text-ink-secondary", card: "detail" },
];
</script>

<template>
  <div class="space-y-6">
    <!-- A7 / FUEL-T5. These rows are EFS's own, so this tab cannot show a wrong one — only a
         missing one, and a stopped poller reads exactly like a quiet week. Above the filters, where
         a reader meets it before drawing a conclusion from a short list. -->
    <FeedFreshnessLine feed="rejected" />

    <!-- FUEL-T5, and it matters more here than anywhere else in the section: one decline in five
         resolves to no truck (696 of 3,445, measured 2026-09-02) on the tab whose whole job is a
         fraud signal. A reader scoping this to a unit was seeing four fifths of it, unannounced. -->
    <RowCoverageLine :coverage="coverage" />

    <DataWorkspace>
    <FilterBar
      v-model:search="search"
      embedded
      search-placeholder="Search unit, driver, location, reason…"
      :count="total"
      count-label="declines"
      :chips="chips"
      :more-count="moreCount"
      :active-count="activeFilterCount"
      @remove="removeChip"
      @clear-all="clearAll"
    >
      <template #filters>
        <FilterSelect v-model="suspicion" label="Risk" :options="suspicionOptions" />
        <FilterSelect v-model="unit" label="Unit" :options="unitOptions" multiple />
        <FilterSelect v-model="errorCode" label="Reason" :options="errorOptions" />
        <DateRangeFilter :from="shared.from.value" :to="shared.to.value" @update:from="setFrom" @update:to="setTo" />
      </template>
      <template #more>
        <FilterSelect v-model="stateF" label="State" :options="stateOptions" block />
        <FilterSelect v-model="driver" label="Driver" :options="driverOptions" block />
        <FilterSelect v-model="policy" label="Policy" :options="policyOptions" block />
      </template>
      <template #actions>
        <BaseButton
          size="sm"
          variant="secondary"
          title="Which truck each card belongs to, learned from its fills"
          @click="cardsOpen = true"
        >
          Cards{{ cardList.length ? ` (${cardList.length})` : "" }}
        </BaseButton>
        <BaseButton
          v-if="session.can('fuel')"
          size="sm"
          :disabled="rescoring"
          title="Check each declined attempt again against the truck's location and the card's history"
          @click="rescore"
        >
          {{ rescoring ? "Rechecking…" : "Recheck" }}
        </BaseButton>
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
    <p class="px-4 py-3 text-xs text-ink-tertiary">{{ FUEL_LOG_DATES_NOTE }}</p>

    <DataTable
      embedded
      :columns="columns"
      :rows="rows"
      row-key="id"
      :loading="isLoading"
      :error="isError ? 'Could not load declines.' : null"
      :retrying="isFetching"
      :sort="sort"
      pin-first-column
      :row-class="() => 'cursor-pointer'"
      empty-text="No declined transactions match — adjust the filters, or use Backfill EFS reports in the page header."
      @sort="onSort"
      @retry="refetch"
      @row-click="selectedRow = $event"
    >
      <template #cell-suspicion_level="{ row }">
        <span
          v-if="row.suspicion_level && row.suspicion_level !== 'clear'"
          :class="[BADGE_BASE, suspicionTone(row.suspicion_level)]"
          :title="(row.suspicion_reasons ?? []).map((r) => r.detail).join(' · ')"
          >{{ row.suspicion_level }}</span
        >
        <span v-else-if="row.suspicion_level === 'clear'" class="text-xs text-ink-tertiary">Clear</span>
        <span v-else class="text-xs text-ink-tertiary">—</span>
      </template>
      <template #cell-declined_at="{ row }">{{ fmt(row.declined_at, row.state) }}</template>
      <template #cell-driver_name="{ row }">
        <span v-if="row.driver_name" :title="driverNote(row)">{{ row.driver_name }}</span>
        <span v-else class="text-xs text-ink-tertiary">—</span>
      </template>
      <template #cell-error_code="{ row }">
        <span :class="[BADGE_BASE, toneClass('danger')]">{{ row.error_code }}</span>
      </template>
      <!-- W7 (chunk 14b): the reason in plain words, EFS's own trace one hover away. -->
      <template #cell-error_description="{ row }">
        <span :title="row.error_description ?? ''">{{ plainDeclineReason(row.error_code, row.error_description) }}</span>
      </template>
      <template #cell-policy_name="{ row }">{{ row.policy_name?.trim() }}</template>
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

    <!-- Card → truck assignments (read-only; learned from fill history, manual rows authoritative) -->
    <SlideOver :open="cardsOpen" title="Card assignments" @close="cardsOpen = false">
      <div class="space-y-3 text-sm">
        <p class="text-xs text-ink-muted">
          The truck each card belongs to. A declined attempt is compared with it. A card is assigned when
          at least 5 of its fills, and 70% or more of them, were on one truck. A card that moves between
          trucks gets none. An assignment set by hand is never changed.
        </p>
        <DataTable
          embedded dense :sticky-header="false"
          :columns="cardColumns" :rows="cardList" row-key="id"
          empty-text="No card has a truck yet. Assignments appear when a card has enough fills, or after Recheck."
        >
          <template #cell-source="{ row }">
            <span :class="[BADGE_BASE, toneClass(row.source === 'manual' ? 'brand' : 'neutral')]">{{ row.source }}</span>
          </template>
        </DataTable>
      </div>
    </SlideOver>

    <!-- Decline detail drill-down -->
    <SlideOver :open="!!selectedRow" title="Declined attempt" @close="selectedRow = null">
      <div v-if="selectedRow" class="space-y-5 text-sm">
        <div class="flex items-center justify-between">
          <div>
            <h3 class="text-sm font-semibold text-ink">Unit {{ selectedRow.unit || "—" }}</h3>
            <div class="text-ink-muted">{{ fmt(selectedRow.declined_at, selectedRow.state) }}</div>
            <div v-if="stationLocalNote(selectedRow.declined_at, selectedRow.state)" class="text-xs text-ink-tertiary">
              Station local: {{ stationLocalNote(selectedRow.declined_at, selectedRow.state) }}
            </div>
          </div>
          <span
            v-if="selectedRow.suspicion_level && selectedRow.suspicion_level !== 'clear'"
            :class="[BADGE_BASE, suspicionTone(selectedRow.suspicion_level), 'capitalize']"
            >{{ selectedRow.suspicion_level }}</span
          >
          <span v-else class="text-xs text-ink-tertiary">Clear</span>
        </div>

        <!-- ui-adoption: not-a-notice — the decline's own record (code badge, plain reason, the raw EFS string, the policy), structured content on a tint rather than a sentence about the page. -->
        <div class="rounded-control bg-danger-50 p-3 ring-1 ring-danger-100">
          <div class="flex items-center gap-2">
            <span :class="[BADGE_BASE, toneClass('danger')]">{{ selectedRow.error_code }}</span>
            <span class="font-medium text-danger-800">{{ plainDeclineReason(selectedRow.error_code, selectedRow.error_description) }}</span>
          </div>
          <p v-if="selectedRow.error_description" class="mt-1 font-mono text-xs text-danger-700">EFS: {{ selectedRow.error_description }}</p>
          <p v-if="selectedRow.policy_name" class="mt-1 text-xs text-danger-700">Policy: {{ selectedRow.policy_name.trim() }}</p>
        </div>

        <div v-if="(selectedRow.suspicion_reasons ?? []).length" class="space-y-2">
          <h4 class="text-xs font-semibold uppercase tracking-wide text-ink-muted">Why it was flagged</h4>
          <ul class="space-y-1.5">
            <li v-for="(r, i) in selectedRow.suspicion_reasons ?? []" :key="i" class="flex items-start gap-2 text-ink-secondary">
              <span class="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning-400" aria-hidden="true" />
              <span>{{ r.detail }}</span>
            </li>
          </ul>
        </div>

        <FactList :facts="selectedFacts" :columns="2" data-testid="decline-facts">
          <!-- The driver carries where the name came from, or why there is none: an unmarked name
               would read as evidence of presence (DRIVER_SOURCE_NOTE above). -->
          <template #value-driver="{ fact }">
            <span v-if="fact.value">{{ fact.value }}</span>
            <span v-else class="font-normal text-ink-tertiary">—</span>
            <span v-if="selectedRow.driver_name && driverNote(selectedRow)" class="mt-0.5 block text-xs font-normal text-ink-tertiary">
              {{ driverNote(selectedRow) }}
            </span>
            <span v-else-if="!selectedRow.driver_name" class="mt-0.5 block text-xs font-normal text-ink-tertiary">
              EFS does not say who used the card for a declined attempt, and this card could not be matched to a driver.
            </span>
          </template>
          <template #value-import="{ fact }">
            <span v-if="fact.value" class="font-mono text-xs">{{ fact.value }}</span>
            <span v-else class="font-normal text-ink-tertiary">—</span>
          </template>
        </FactList>
      </div>
    </SlideOver>
  </div>
</template>
