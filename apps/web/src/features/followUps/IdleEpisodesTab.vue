<script setup lang="ts">
import { computed, watch } from "vue";
import { formatDisplayDateTime, IDLE_CALL_AFTER_TEXT_MIN, IDLE_EPISODE_DECISION_LABELS, IDLE_EPISODE_DECISIONS, IDLE_EPISODE_MAX_DAYS, shiftDay, type IdleEpisodeLine, type IdleEpisodeQuery } from "@silvicom/shared";
import { AppBadge, DataTable, DataWorkspace, FilterBar, SORT_DIRECTIONS, sortRows, TablePagination, useQueryState, useTouchTargets, useUrlSort, type DataTableColumn } from "@silvicom/ui";
import DateRangeFilter from "@/components/DateRangeFilter.vue";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import { formatPhone, phoneDialString } from "@/lib/format";
import { useIdleEpisodesQuery } from "./useFollowUps";
import {
  idleDecisionLabel,
  idleDecisionNote,
  idleDecisionSummary,
  idleMinutesLabel,
  idlePlaceHref,
  idleRunningLabel,
  idleSortValue,
  idleOverdue,
  idleRowTone,
  idleUrgencyNote,
  matchesIdleSearch,
} from "./idleEpisodeRows";

/**
 * Follow-ups › Idling (IDLE-TEXTS-PLAN IT4, D-IT11): every stop at which a parked truck idled 15+ minutes,
 * with the gate's decision — "Would text", "Held: waiting at a delivery", "Texted" — and its reason. Since
 * ORC-C4 (D-ORC41) it is the lower half of the one Idling tab: the idling playbook's cases above, these
 * watched stops beneath.
 *
 * It is a LIST, not a call queue: ~300 stops a day would bury a desk built for ~22 lines (D-IT12). A line to
 * call opens on the desk only when a text did not work — which needs texts that were sent (IT5). Until
 * then this is what the Watch week is reviewed from (D-IT9).
 *
 * ── READS AS THE DESK BESIDE IT (2026-12-01 polish) ─────────────────────────────────────────────────
 * The days are the house date filter (`DateRangeFilter`, From/To in the URL as every dated list keeps
 * them), the counts line is the desk's "today" line, and the card title carries no link: a card
 * stretches its title's link over the whole card (contract §9 rule 3), so the phone that sat in the
 * title turned a tap on a stop into a call — the desk's own lesson (followUps.desk.spec, 2026-11-29).
 *
 * ── THE ROW CARRIES THE COLOUR (2026-12-01, the office's feedback on the release) ───────────────────
 * A badge per row made every row look alike at a glance. The whole row is tinted instead, in the badge's
 * own soft colours (`idleRowTone`): Would text blue, Texted green, Held orange, Idling plain — and red,
 * over any of them, for a truck still idling 30 minutes after its text. The decision stays in words in
 * its column, and the counts line above the list is the key: each count wears its rows' colour.
 */
const PAGE_SIZE = 20;
/**
 * Its own URL scope (`stops.search`, `stops.page`, `stops.sort`…): since ORC-C4 (D-ORC41) the stops sit under
 * the Idling category's cases on ONE tab, and both lists keep a search, a page and a sort — unscoped, typing in
 * one would filter the other, and "unit" sorts both.
 */
const qs = useQueryState("stops");
/** A hand-edited date that is not a calendar day reads as unset (the Odometer page's rule). */
const isoDay = (key: string) => {
  const p = qs.param(key);
  return computed<string | undefined>({
    get: () => (/^\d{4}-\d{2}-\d{2}$/.test(p.value) ? p.value : undefined),
    set: (v) => (p.value = v ?? ""),
  });
};
const from = isoDay("from");
const to = isoDay("to");
const decision = qs.param("decision", IDLE_EPISODE_DECISIONS);
const search = qs.param("search");
const page = qs.page();
const days = computed<IdleEpisodeQuery>(() => ({ from: from.value, to: to.value }));
watch([from, to, decision, search], () => (page.value = 1));

const { data, dataUpdatedAt, isLoading, isError, isFetching, refetch } = useIdleEpisodesQuery(days);
/** Urgency is judged at the read's own instant, so a row turns red with the minute's refresh, not mid-render. */
const readAt = computed(() => dataUpdatedAt?.value || Date.now());
const tone = (r: unknown) => idleRowTone(line(r), readAt.value);
/** The API refuses more than a month (a "Last 90 days" preset is one click away); the page says why in its own words. */
const tooManyDays = computed(() => !!from.value && !!to.value && from.value < shiftDay(to.value, -(IDLE_EPISODE_MAX_DAYS - 1)));
const loadError = computed(() => (tooManyDays.value ? `Pick at most ${IDLE_EPISODE_MAX_DAYS} days at a time.` : "Could not load the idling stops."));

const columns: DataTableColumn[] = [
  { key: "unit", label: "Truck", sortable: true, card: "title", width: "sm" },
  { key: "driver", label: "Driver", sortable: true, card: "sentence", width: "lg" },
  { key: "started", label: "Started", sortable: true, card: "meta", width: "sm" },
  { key: "minutes", label: "Idle", sortable: true, numeric: true, card: "meta", width: "sm" },
  { key: "decision", label: "Decision", card: "status", width: "lg" },
];
const { sort: urlSort, onSort } = useUrlSort(qs.param("sort", ["unit", "driver", "started", "minutes"]), qs.param("dir", SORT_DIRECTIONS));
/** Newest stop first until a header is clicked. */
const sort = computed(() => (urlSort.value.key ? urlSort.value : { key: "started", dir: "desc" as const }));

const searched = computed(() => (data.value?.episodes ?? []).filter((e) => matchesIdleSearch(e, search.value)));
const rows = computed(() => sortRows(searched.value.filter((e) => !decision.value || e.decision === decision.value), sort.value, idleSortValue));
const pageRows = computed(() => rows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
/** Counted before the decision filter, so picking "Held" does not make the other counts read 0. */
const summary = computed(() => idleDecisionSummary(searched.value));
/** Red rows, counted for the key: the one colour no decision owns. */
const overdue = computed(() => searched.value.filter((e) => idleOverdue(e, readAt.value)).length);

const DECISION_OPTIONS = IDLE_EPISODE_DECISIONS.map((d) => ({ value: d, label: IDLE_EPISODE_DECISION_LABELS[d] }));
const activeFilterCount = computed(() => (search.value.trim() ? 1 : 0) + (from.value || to.value ? 1 : 0) + (decision.value ? 1 : 0));
function resetFilters() {
  qs.set({ search: undefined, from: undefined, to: undefined, decision: undefined });
}
const daysLabel = computed(() => (from.value || to.value ? "on these days" : "today"));

/** Watch says plainly that nothing went to a phone; Off says the check is not running. */
const modeNote = computed(() => {
  if (data.value?.mode === "off") return "Idle texts are off: no stop is being watched.";
  if (data.value?.mode === "watch") return "Watch mode: nothing is sent to drivers. Would text is the text that would have gone.";
  return null;
});

const touch = useTouchTargets();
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
        <DateRangeFilter v-model:from="from" v-model:to="to" />
        <FilterSelect v-model="decision" label="Decision" :options="DECISION_OPTIONS" />
      </template>
    </FilterBar>

    <!-- The counts are the key: each wears the colour its rows wear (neutral is the plain row). -->
    <div v-if="summary.length || modeNote" class="px-4 pb-3 text-sm sm:px-6" data-test="idle-summary">
      <p v-if="summary.length" class="flex flex-wrap items-center gap-2">
        <AppBadge v-for="s in summary" :key="s.decision" :tone="s.tone ?? 'neutral'">{{ s.label }} {{ s.count }}</AppBadge>
        <AppBadge v-if="overdue" tone="danger" data-test="idle-overdue">Still idling {{ IDLE_CALL_AFTER_TEXT_MIN }}+ min after the text {{ overdue }}</AppBadge>
      </p>
      <p v-if="modeNote" class="mt-1 text-ink-tertiary" data-test="idle-mode-note">{{ modeNote }}</p>
    </div>

    <DataTable
      :columns="columns"
      :rows="pageRows"
      embedded
      row-key="id"
      :sort="sort"
      :loading="isLoading"
      :error="isError ? loadError : null"
      :retrying="isFetching"
      :nowrap="false"
      :row-tone="tone"
      @retry="refetch"
      @sort="onSort"
    >
      <template #empty>
        <p v-if="search.trim() || decision">No idling stop matches these filters.</p>
        <p v-else>No truck idled 15 minutes while parked {{ daysLabel }}.</p>
      </template>
      <!-- No link in the title: a card stretches its title's link over the whole card (contract §9 rule 3). -->
      <template #cell-unit="{ row }">
        <span class="block font-medium text-ink">Truck {{ line(row).unit ?? "—" }}</span>
      </template>
      <template #cell-driver="{ row }">
        <span class="flex flex-wrap items-center gap-x-2">
          <span class="text-ink-secondary">{{ line(row).driverName ?? "No driver named" }}</span>
          <a
            v-if="phoneDialString(line(row).driverPhone)"
            :href="`tel:${phoneDialString(line(row).driverPhone)}`"
            :class="touch ? 'min-h-12 basis-full' : ''"
            class="inline-flex items-center text-sm font-medium text-link hover:text-link-hover"
            @click.stop
          >{{ formatPhone(line(row).driverPhone) }}</a>
        </span>
      </template>
      <template #cell-started="{ row }">
        <span class="block text-ink-secondary">{{ formatDisplayDateTime(line(row).idleSince) }}</span>
        <a
          :href="idlePlaceHref(line(row))"
          target="_blank"
          rel="noopener"
          :class="touch ? 'min-h-12' : ''"
          class="inline-flex items-center text-xs font-medium text-link hover:text-link-hover"
          @click.stop
        >{{ line(row).state ? `Map · ${line(row).state}` : "Map" }}</a>
      </template>
      <template #cell-minutes="{ row }">
        <span class="block text-ink-secondary">{{ idleMinutesLabel(line(row).idleMinutes) }}</span>
        <span v-if="idleRunningLabel(line(row))" class="block text-xs text-ink-tertiary">{{ idleRunningLabel(line(row)) }}</span>
      </template>
      <template #cell-decision="{ row }">
        <span class="block font-medium text-ink" :data-tone="tone(row) ?? undefined">{{ idleDecisionLabel(line(row)) }}</span>
        <span v-if="idleUrgencyNote(line(row), readAt)" class="block text-xs font-medium text-danger-700">{{ idleUrgencyNote(line(row), readAt) }}</span>
        <span v-if="idleDecisionNote(line(row))" class="block text-xs text-ink-tertiary">{{ idleDecisionNote(line(row)) }}</span>
        <a
          v-if="line(row).samsaraIncidentUrl"
          :href="line(row).samsaraIncidentUrl!"
          target="_blank"
          rel="noopener"
          :class="touch ? 'min-h-12' : ''"
          class="inline-flex items-center text-xs font-medium text-link hover:text-link-hover"
          @click.stop
        >Samsara alert</a>
      </template>
      <template #footer>
        <p v-if="data?.truncated" class="px-4 pt-3 text-xs text-ink-tertiary sm:px-6">Only the newest stops are listed. Pick fewer days to see the rest.</p>
        <TablePagination :page="page" :page-size="PAGE_SIZE" :total="rows.length" :loading="isFetching" @update:page="page = $event" />
      </template>
    </DataTable>
  </DataWorkspace>
</template>
