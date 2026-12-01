<script setup lang="ts">
import { computed, watch } from "vue";
import { formatDisplayDateTime, IDLE_EPISODE_DECISION_LABELS, IDLE_EPISODE_DECISIONS, IDLE_EPISODE_RANGES, type IdleEpisodeLine } from "@silvicom/shared";
import { AppBadge, DataTable, DataWorkspace, FilterBar, SORT_DIRECTIONS, sortRows, TablePagination, useQueryState, useUrlSort, type DataTableColumn } from "@silvicom/ui";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import { formatPhone, phoneDialString } from "@/lib/format";
import { useIdleEpisodesQuery } from "./useFollowUps";
import { idleDecisionBadge, idleDecisionNote, idleMinutesLabel, idlePlaceHref, idleSortValue, matchesIdleSearch } from "./idleEpisodeRows";

/**
 * Follow-ups › Idling (IDLE-TEXTS-PLAN IT4, D-IT11): every stop at which a parked truck idled 15+ minutes,
 * with the gate's decision — "Would text", "Held: waiting at a delivery", "Texted" — and its reason.
 *
 * It is a LIST, not a call queue: ~300 stops a day would bury a desk built for ~22 lines (D-IT12). A line to
 * call opens on the desk only when a text did not work — which needs texts that were sent (IT5). Until
 * then this is what the Watch week is reviewed from (D-IT9).
 *
 * Its own range, decision, search, sort and page are in the URL beside the desk's (D-US2); the desk's
 * `category=idling` is what selected it.
 */
const PAGE_SIZE = 20;
const qs = useQueryState();
const range = qs.param("range", IDLE_EPISODE_RANGES.filter((r) => r !== "today"));
const decision = qs.param("decision", IDLE_EPISODE_DECISIONS);
const search = qs.param("search");
const page = qs.page();
const rangeValue = computed(() => (range.value || "today") as (typeof IDLE_EPISODE_RANGES)[number]);
watch([range, decision, search], () => (page.value = 1));

const { data, isLoading, isError, isFetching, refetch } = useIdleEpisodesQuery(rangeValue);

const columns: DataTableColumn[] = [
  { key: "unit", label: "Truck / driver", sortable: true, card: "title", width: "lg" },
  { key: "started", label: "Started", sortable: true, card: "meta", width: "sm" },
  { key: "minutes", label: "Idle", sortable: true, numeric: true, card: "meta", width: "sm" },
  { key: "decision", label: "Decision", card: "status", width: "lg" },
];
const { sort: urlSort, onSort } = useUrlSort(qs.param("sort", ["unit", "started", "minutes"]), qs.param("dir", SORT_DIRECTIONS));
/** Newest stop first until a header is clicked. */
const sort = computed(() => (urlSort.value.key ? urlSort.value : { key: "started", dir: "desc" as const }));

const rows = computed(() => {
  const list = (data.value?.episodes ?? []).filter((e) => (!decision.value || e.decision === decision.value) && matchesIdleSearch(e, search.value));
  return sortRows(list, sort.value, idleSortValue);
});
const pageRows = computed(() => rows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));

const RANGE_OPTIONS = [{ value: "week", label: "Last 7 days" }];
const DECISION_OPTIONS = IDLE_EPISODE_DECISIONS.map((d) => ({ value: d, label: IDLE_EPISODE_DECISION_LABELS[d] }));
const activeFilterCount = computed(() => (search.value.trim() ? 1 : 0) + (range.value ? 1 : 0) + (decision.value ? 1 : 0));
function resetFilters() {
  qs.set({ search: undefined, range: undefined, decision: undefined });
}

/** Watch says plainly that nothing went to a phone; Off says the check is not running. */
const modeNote = computed(() => {
  if (data.value?.mode === "off") return "Idle texts are off: no stop is being watched.";
  if (data.value?.mode === "watch") return "Watch mode: nothing is sent to drivers. Would text is the text that would have gone.";
  return null;
});

const line = (r: unknown) => r as IdleEpisodeLine;
</script>

<template>
  <DataWorkspace>
    <FilterBar
      v-model:search="search"
      embedded
      search-placeholder="Search truck, driver, state, reason…"
      :count="rows.length"
      count-label="stops"
      :active-count="activeFilterCount"
      @clear-all="resetFilters"
    >
      <template #filters>
        <FilterSelect v-model="range" label="Today" :options="RANGE_OPTIONS" />
        <FilterSelect v-model="decision" label="Decision" :options="DECISION_OPTIONS" />
      </template>
    </FilterBar>

    <p v-if="modeNote" class="px-4 pb-3 text-sm text-ink-secondary sm:px-6" data-test="idle-mode-note">{{ modeNote }}</p>

    <DataTable
      :columns="columns"
      :rows="pageRows"
      embedded
      row-key="id"
      :sort="sort"
      :loading="isLoading"
      :error="isError ? 'Could not load the idling stops.' : null"
      :retrying="isFetching"
      :nowrap="false"
      @retry="refetch"
      @sort="onSort"
    >
      <template #empty>
        <p v-if="activeFilterCount">No idling stop matches these filters.</p>
        <p v-else>No truck has idled 15 minutes while parked {{ rangeValue === "week" ? "in the last 7 days" : "today" }}.</p>
      </template>
      <template #cell-unit="{ row }">
        <span class="block font-medium text-ink">Truck {{ line(row).unit ?? "—" }}</span>
        <span class="flex flex-wrap items-center gap-x-2">
          <span class="text-ink-secondary">{{ line(row).driverName ?? "No driver named" }}</span>
          <a
            v-if="phoneDialString(line(row).driverPhone)"
            :href="`tel:${phoneDialString(line(row).driverPhone)}`"
            class="inline-flex items-center text-sm font-medium text-link hover:text-link-hover"
            @click.stop
          >{{ formatPhone(line(row).driverPhone) }}</a>
        </span>
      </template>
      <template #cell-started="{ row }">
        <span class="block text-ink-secondary">{{ formatDisplayDateTime(line(row).idleSince) }}</span>
        <a :href="idlePlaceHref(line(row))" target="_blank" rel="noopener" class="text-xs font-medium text-link hover:text-link-hover" @click.stop>{{ line(row).state ? `Map · ${line(row).state}` : "Map" }}</a>
      </template>
      <template #cell-minutes="{ row }">
        <span class="text-ink-secondary">{{ idleMinutesLabel(line(row).idleMinutes) }}</span>
      </template>
      <template #cell-decision="{ row }">
        <AppBadge :tone="idleDecisionBadge(line(row)).tone">{{ idleDecisionBadge(line(row)).text }}</AppBadge>
        <span v-if="idleDecisionNote(line(row))" class="block text-xs text-ink-tertiary">{{ idleDecisionNote(line(row)) }}</span>
        <a
          v-if="line(row).samsaraIncidentUrl"
          :href="line(row).samsaraIncidentUrl!"
          target="_blank"
          rel="noopener"
          class="text-xs font-medium text-link hover:text-link-hover"
          @click.stop
        >Samsara alert</a>
      </template>
      <template #footer>
        <p v-if="data?.truncated" class="px-4 pt-3 text-xs text-ink-tertiary sm:px-6">Only the newest stops are listed. Pick Today to see the rest of today.</p>
        <TablePagination :page="page" :page-size="PAGE_SIZE" :total="rows.length" :loading="isFetching" @update:page="page = $event" />
      </template>
    </DataTable>
  </DataWorkspace>
</template>
