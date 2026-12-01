<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useElementSize, useMediaQuery } from "@vueuse/core";
import { FOLLOW_UP_CATEGORIES, FOLLOW_UP_CATEGORY_LABELS, surfaceAllowed, SURFACES, FOLLOW_UP_SEVERITIES, FOLLOW_UP_SNOOZE_REASON_LABELS, formatDisplayDate, formatDisplayDateTime, type FollowUpCategory, type FollowUpLine } from "@silvicom/shared";
import {
  AppBadge,
  AppButton,
  AppTabs,
  BulkActionBar,
  DataTable,
  DataWorkspace,
  FilterBar,
  SORT_DIRECTIONS,
  sortRows,
  TablePagination,
  useQueryState,
  useUrlSort,
  type DataTableColumn,
  useListKeys,
  useTouchTargets,
} from "@silvicom/ui";
import PageHeader from "@/components/ui/PageHeader.vue";
import SideColumn from "@/components/sideColumn/SideColumn.vue";
import { SIDE_COLUMN_DOCKED, type ColumnWidthSpec } from "@/components/sideColumn/sideColumns";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import { formatPhone, phoneDialString } from "@/lib/format";
import { useFollowUpsQuery } from "@/features/followUps/useFollowUps";
import FollowUpDrawer from "@/features/followUps/FollowUpDrawer.vue";
import FollowUpGroupDrawer from "@/features/followUps/FollowUpGroupDrawer.vue";
import FollowUpPane from "@/features/followUps/FollowUpPane.vue";
import { useHistoryStep } from "@/features/followUps/useHistoryStep";
import IdleEpisodesTab from "@/features/followUps/IdleEpisodesTab.vue";
import { useSessionStore } from "@/stores/session";
import { DESK_VIEW_LABELS, DESK_VIEWS, linesByPerson, linesOfView, TODAY_GROUP_LABELS, todayGroup, todaySummary } from "@/features/followUps/deskViews";
import {
  agoLabel,
  driverLabel,
  followUpListSort,
  followUpSortValue,
  matchesFollowUpSearch,
  problemDetail,
  SEVERITY_BADGE,
  stateBadge,
  unitLabel,
} from "@/features/followUps/followUpRows";

/**
 * Follow-ups — the warning desk (WARNING-DESK-PLAN §4, D-WD1/D-WD13). Samsara's warnings, one line per
 * problem that keeps happening on the same truck, trailer or driver, opened at the rule's Nth time.
 *
 * ONE component, two screens: Maintenance › Follow-ups (`/shop/follow-ups`, every category) and Loads ›
 * Route follow-ups (`/loads/follow-ups`, `routeOnly`, category fixed to Route). Which categories arrive
 * is the API's answer. Tab, view, filters, search, sort, page and the open line are in the URL (D-US2).
 *
 * ── VIEWS (V2 C2, D-WD27) ────────────────────────────────────────────────────────────────────────
 * Today (the default: what needs somebody now, by group) · All open · By driver (one call per person,
 * D-WD26) · Snoozed · Closed. One `?view=` and one table on screen, so contract §9 rule 9 holds. Today's
 * three groups are said above the table with their counts and their oldest line, and order the rows; the
 * row says which group it is in. DataTable has no section rows, and adding them to a shared table for one
 * page is the wrong trade — the order plus the count carry the same reading.
 *
 * ── THE OPEN LINE (V2 C1, D-WD31 amended 2026-11-30) ─────────────────────────────────────────────
 * From a 1280 px window the open line is a column docked at the window's right edge, full height, pushing
 * the page — Ask AI's column (`SideColumn`, `sideColumns.ts`; owner, 2026-11-30: "the same way Samsara
 * solves this column"). `j`/`k` walk the list, `Esc` closes. Below 1280 px the drawer opens over the list —
 * the whole screen on a phone. Opening a line or a driver is a history step (`useHistoryStep`), so Back
 * closes it.
 *
 * ── SEVERAL AT ONCE (D-WD30) ─────────────────────────────────────────────────────────────────────
 * Tick rows (checkboxes from `md`; on a phone after "Select") and record one act for all of them, all saved
 * or none (`FollowUpGroupDrawer`).
 */
const props = withDefaults(defineProps<{ routeOnly?: boolean }>(), { routeOnly: false });

const PAGE_SIZE = 20;
const qs = useQueryState();
const search = qs.param("search");
const view = qs.param("view", DESK_VIEWS.filter((v) => v !== "today"));
const whose = qs.param("whose", ["mine"]);
const severity = qs.param("severity", FOLLOW_UP_SEVERITIES);
const openId = useHistoryStep(qs.param("open"), "open", qs.set);
const personKey = useHistoryStep(qs.param("person"), "person", qs.set);
const page = qs.page();
const currentView = computed(() => (view.value || "today") as (typeof DESK_VIEWS)[number]);

/**
 * Idling (IDLE-TEXTS IT4, D-IT11) is a tab beside the categories, not one of them: it lists idle stops, not
 * follow-up lines. It shows to whoever holds the desk's own screen — the catalogue's answer, as the API's
 * `/api/idle/episodes` gate asks it — so a dispatcher on Route follow-ups never sees it.
 */
const session = useSessionStore();
const DESK = SURFACES.find((s) => s.key === "maintenance.follow-ups");
const seesIdling = computed(() => !props.routeOnly && !!DESK && surfaceAllowed(DESK, session.role, session.sections, session.surfaces));
type Tab = FollowUpCategory | "all" | "idling";
const tab = computed<Tab>({
  get: () => {
    if (props.routeOnly) return "route";
    if (seesIdling.value && qs.one("category") === "idling") return "idling";
    return (["all", ...FOLLOW_UP_CATEGORIES] as const).find((t) => t === qs.one("category")) ?? "all";
  },
  set: (v) => qs.set({ category: v === "all" ? undefined : v }),
});
const closed = computed(() => currentView.value === "closed");
const mine = computed(() => whose.value === "mine");
watch([search, view, whose, severity, tab], () => (page.value = 1));

const deskTab = computed<FollowUpCategory | "all">(() => (tab.value === "idling" ? "all" : tab.value));
const { data, isLoading, isError, isFetching, refetch } = useFollowUpsQuery(deskTab, closed, mine);

// "2 h ago" is read against a clock that moves with each minute's refresh.
const now = ref(Date.now());
watch(data, () => (now.value = Date.now()));

const columns: DataTableColumn[] = [
  { key: "problem", label: "Problem", sortable: true, card: "title", width: "lg" },
  { key: "unit", label: "Unit / driver", sortable: true, card: "sentence", width: "lg" },
  { key: "lastAt", label: "Last time", sortable: true, card: "meta", width: "sm" },
  { key: "state", label: "State", card: "status", width: "sm" },
];
const sortParam = qs.param("sort", columns.filter((c) => c.sortable).map((c) => c.key));
const { sort: urlSort, onSort } = useUrlSort(sortParam, qs.param("dir", SORT_DIRECTIONS));
const sort = computed(() => followUpListSort(urlSort.value, closed.value));

const filtered = computed(() =>
  (data.value?.lines ?? []).filter((l) => (!severity.value || l.severity === severity.value) && matchesFollowUpSearch(l, search.value)),
);
/** Today keeps its group order until a header is clicked; every other view reads the URL's sort. */
const rows = computed(() => {
  const inView = linesOfView(filtered.value, currentView.value);
  // The URL's own `sort`, not `urlSort`: that one answers a default when the URL names none.
  return currentView.value === "today" && !sortParam.value ? inView : sortRows(inView, sort.value, followUpSortValue);
});
const pageRows = computed(() => rows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
const summary = computed(() => (currentView.value === "today" ? todaySummary(filtered.value) : []));

// ── By driver (D-WD26) ──
const people = computed(() => (currentView.value === "driver" ? linesByPerson(rows.value) : []));
const pagePeople = computed(() => people.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
const nobodyToCall = computed(() => (currentView.value === "driver" ? rows.value.filter((l) => !l.personKey).length : 0));
/** By driver counts people; every other view counts lines (listed in `plural.test.ts`'s FROM_SCRIPT). */
const countLabel = computed(() => (currentView.value === "driver" ? "drivers" : "follow-ups"));
const listLength = computed(() => (currentView.value === "driver" ? people.value.length : rows.value.length));
// A pasted `?page=9` or a line closed by a colleague never leaves the desk on an empty page.
watch([() => listLength.value, () => Boolean(data.value)], ([n, loaded]) => {
  const maxPage = Math.max(1, Math.ceil(n / PAGE_SIZE));
  if (loaded && page.value > maxPage) page.value = maxPage;
});
const personColumns: DataTableColumn[] = [
  { key: "name", label: "Driver", card: "title" },
  { key: "problems", label: "Problems", card: "sentence" },
  { key: "count", label: "Lines", card: "meta" },
];
const openPerson = computed(() => people.value.find((p) => p.key === personKey.value) ?? linesByPerson(linesOfView(filtered.value, "driver")).find((p) => p.key === personKey.value) ?? null);
type Person = (typeof people.value)[number];
const personOf = (r: unknown) => r as Person;

// ── several at once (D-WD30) ──
const wide = useMediaQuery("(min-width: 768px)");
const selecting = ref(false);
const ticked = ref(new Set<string>());
const canTick = computed(() => currentView.value !== "closed" && currentView.value !== "driver");
const selectable = computed(() => canTick.value && (wide.value || selecting.value));
const tickedLines = computed(() => (data.value?.lines ?? []).filter((l) => ticked.value.has(l.id)));
const bulkOpen = ref(false);
watch([view, tab, whose], () => (ticked.value = new Set()));
function bulkDone() {
  bulkOpen.value = false;
  ticked.value = new Set();
  selecting.value = false;
}

const tabItems = computed(() => {
  const visible: readonly FollowUpCategory[] = data.value?.categories ?? FOLLOW_UP_CATEGORIES;
  let total = 0;
  for (const c of visible) total += data.value?.counts[c] ?? 0;
  return [
    { value: "all", label: "All", badge: data.value ? total : undefined },
    ...FOLLOW_UP_CATEGORIES.filter((c) => visible.includes(c)).map((c) => ({ value: c, label: FOLLOW_UP_CATEGORY_LABELS[c], badge: data.value?.counts[c] })),
    ...(seesIdling.value ? [{ value: "idling", label: "Idling", badge: undefined }] : []),
  ];
});
const showTabs = computed(() => !props.routeOnly && (data.value?.categories.length ?? 4) > 1);

// Today is "" — the view a plain link opens — so it stays out of the URL (useQueryState's fallback rule).
const VIEW_OPTIONS = DESK_VIEWS.map((v) => ({ value: v === "today" ? "" : v, label: DESK_VIEW_LABELS[v] }));
const WHOSE_OPTIONS = [{ value: "mine", label: "Mine" }];
// The badge's own words, so the filter and the line cannot name a severity differently.
const SEVERITY_OPTIONS = FOLLOW_UP_SEVERITIES.map((s) => ({ value: s, label: SEVERITY_BADGE[s]?.text ?? "Normal" }));
const activeFilterCount = computed(
  () => (search.value.trim() ? 1 : 0) + (view.value ? 1 : 0) + (whose.value ? 1 : 0) + (severity.value ? 1 : 0),
);
/** Clears what narrows the list and keeps the sort (contract §5.5 rule 5). Back to Today. */
function resetFilters() {
  qs.set({ search: undefined, view: undefined, whose: undefined, severity: undefined });
}

const emptyText = computed(() => {
  if (closed.value) return "No follow-up was closed recently.";
  if (currentView.value === "today") return "Nothing needs a call right now. The rest of the open lines are under All open.";
  if (currentView.value === "snoozed") return "Nothing is set aside.";
  if (props.routeOnly) return "No truck is repeatedly out of route. A follow-up opens when Samsara warns about the same truck again and again.";
  return "Nothing to follow up. A line opens when Samsara warns about the same truck, trailer or driver again and again.";
});
const description = computed(() =>
  props.routeOnly
    ? "Trucks Samsara keeps warning are out of route. The shop's follow-up desk sees the same lines, so whoever handles one closes it for both."
    : "Samsara's warnings that keep happening, one line per problem. Call the driver, send the unit to the shop, and close it with a note.",
);

const lineOf = (r: unknown) => r as FollowUpLine;
/** The one sentence under the state: whose it is, when to call back, why it is aside. */
function workflowNote(l: FollowUpLine): string | null {
  const parts: string[] = [];
  if (currentView.value === "today") {
    const g = todayGroup(l);
    if (g) parts.push(TODAY_GROUP_LABELS[g]);
  }
  if (l.cantReach) parts.push("Can't reach the driver");
  if (l.dueAt && !closed.value) parts.push(`${l.callBackDue ? "Call back now" : "Call back"} ${formatDisplayDateTime(l.dueAt)}`);
  if (l.snoozed && l.snoozedUntil) parts.push(`Aside until ${formatDisplayDate(l.snoozedUntil)}${l.snoozeReason ? ` · ${FOLLOW_UP_SNOOZE_REASON_LABELS[l.snoozeReason]}` : ""}`);
  if (l.assignee && !closed.value) parts.push(l.mine ? "Yours" : l.assignee.name);
  return parts.length ? parts.join(" · ") : null;
}
/** A desk-width window: the open line is the docked column. Below it, the drawer. */
const docked = useMediaQuery(SIDE_COLUMN_DOCKED);
const columnOpen = computed(() => docked.value && openId.value !== null);
/**
 * The column's width (`SideColumn`): 480 px by default — the call script and the two-field form read whole
 * there — 400 to 720 when dragged, remembered per screen. At 480 a 1440 px window with the sidebar open
 * keeps the list a table (below).
 */
const COLUMN: ColumnWidthSpec = { storageKey: "fg.follow-up-column-width", initial: 480, min: 400, max: 720 };
const pageKeys = computed(() => pageRows.value.map((l) => l.id));
useListKeys({ keys: pageKeys, selected: openId, select: (k) => (openId.value = k), enabled: docked });
/**
 * The list is a TABLE wherever its four columns fit, and cards only below that (D-WD31 amended
 * 2026-11-30, owner: "on larger screens we should have tables"). The table's cells wrap
 * (`:nowrap="false"`) over the columns' minimum widths, which puts its narrowest at 592 px (measured
 * 2026-11-30); 600 is that, and it sits under the 640 px where the card list splits into two columns
 * (`DataTableCards`, `@[40rem]`), so a zigzag of cards cannot come back. Measured on the list itself:
 * the docked columns take their room from the page, whatever the window says.
 */
const TABLE_AT = 600;
const listEl = ref<HTMLElement | null>(null);
const { width: listWidth } = useElementSize(listEl);
/** The line the column shows — kept while it slides shut, so it does not empty mid-slide. */
const shownId = ref<string | null>(null);
watch(openId, (id) => {
  if (id) shownId.value = id;
}, { immediate: true });
const asCards = computed(() => columnOpen.value && listWidth.value > 0 && listWidth.value < TABLE_AT);
/** A line opened from a driver's or the ticked list takes that drawer's place — one in-place step, not a race of Back and push. */
function openFromGroup(id: string) {
  bulkOpen.value = false;
  qs.set({ person: undefined, open: id });
}
/**
 * Links and rows here are 48 px under the touch floor only (DESIGN-SYSTEM-CONTRACT.md §9 rule 1). They were
 * written `min-h-12` unconditionally, so at a desk with a mouse every phone number and link stood 48 px tall:
 * a desk card was 164 px and a 1419 px window showed 2½ follow-ups (owner's screenshot, 2026-11-29).
 */
const touch = useTouchTargets();
</script>

<template>
  <div class="space-y-6">
    <PageHeader :description="description" />

    <AppTabs v-if="showTabs" v-model="tab" :tabs="tabItems" label="Follow-up category" scrollable />

    <IdleEpisodesTab v-if="tab === 'idling'" />
    <section v-else ref="listEl" aria-label="Follow-ups" class="min-w-0" data-follow-up-list>
        <DataWorkspace>
          <FilterBar
            v-model:search="search"
            embedded
            search-placeholder="Search unit, driver, problem…"
            :count="listLength"
            :count-label="countLabel"
            :active-count="activeFilterCount"
            @clear-all="resetFilters"
          >
            <template #filters>
              <FilterSelect v-model="view" label="View" :options="VIEW_OPTIONS" />
              <FilterSelect v-model="severity" label="Severity" :options="SEVERITY_OPTIONS" />
              <FilterSelect v-model="whose" label="Whose" :options="WHOSE_OPTIONS" />
            </template>
            <template v-if="canTick && !wide" #actions>
              <AppButton size="sm" variant="secondary" data-test="select-toggle" @click="selecting = !selecting; ticked = new Set()">{{ selecting ? "Done" : "Select" }}</AppButton>
            </template>
          </FilterBar>

          <p v-if="summary.length" class="px-4 pb-3 text-sm text-ink-secondary sm:px-6" data-test="today-summary">
            <template v-for="(s, i) in summary" :key="s.group">
              <span v-if="i > 0" aria-hidden="true"> · </span>
              <span class="font-medium text-ink">{{ TODAY_GROUP_LABELS[s.group] }} {{ s.count }}</span>
              <span v-if="s.oldestSince" class="text-ink-tertiary"> (oldest {{ agoLabel(s.oldestSince, now) }})</span>
            </template>
          </p>

          <BulkActionBar :count="ticked.size" @clear="ticked = new Set()">
            <AppButton size="sm" variant="primary" data-test="bulk-record" @click="bulkOpen = true">Record for {{ ticked.size }}…</AppButton>
          </BulkActionBar>

          <DataTable
            v-if="currentView === 'driver'"
            :columns="personColumns"
            :rows="pagePeople"
            embedded
            row-key="key"
            :loading="isLoading"
            :error="isError ? 'Could not load the follow-ups.' : null"
            :retrying="isFetching"
            :cards="asCards"
            :nowrap="false"
            @retry="refetch"
            @row-click="personKey = personOf($event).key"
          >
            <template #empty><p>No driver has an open follow-up.</p></template>
            <!-- No link in the title: a card stretches its title's link over the whole card (contract §9 rule 3),
                 so a phone number there turned a tap on the driver into a call (followUps.desk.spec, 2026-11-29). -->
            <template #cell-name="{ row }">
              <span class="block font-medium text-ink">{{ personOf(row).name }}</span>
            </template>
            <template #cell-problems="{ row }">
              <span class="block text-ink-secondary">{{ [...new Set(personOf(row).lines.map((l) => l.ruleLabel))].join(" · ") }}</span>
              <a v-if="phoneDialString(personOf(row).phone)" :href="`tel:${phoneDialString(personOf(row).phone)}`" :class="{ 'min-h-12': touch }" class="inline-flex items-center text-sm font-medium text-link hover:text-link-hover" @click.stop>{{ formatPhone(personOf(row).phone) }}</a>
            </template>
            <template #cell-count="{ row }">
              <span class="text-ink-secondary">{{ personOf(row).lines.length === 1 ? "1 line" : `${personOf(row).lines.length} lines` }}</span>
            </template>
            <template #footer>
              <p v-if="nobodyToCall" class="px-4 pt-3 text-xs text-ink-tertiary sm:px-6">{{ nobodyToCall }} open {{ nobodyToCall === 1 ? "line has" : "lines have" }} nobody on the unit to call — they are under All open.</p>
              <TablePagination :page="page" :page-size="PAGE_SIZE" :total="people.length" :loading="isFetching" @update:page="page = $event" />
            </template>
          </DataTable>

          <DataTable
            v-else
            :columns="columns"
            :rows="pageRows"
            embedded
            row-key="id"
            :sort="sort"
            :loading="isLoading"
            :error="isError ? 'Could not load the follow-ups.' : null"
            :retrying="isFetching"
            :selectable="selectable"
            :selected="ticked"
            :current-key="columnOpen ? openId : null"
            :cards="asCards"
            :nowrap="false"
            @update:selected="ticked = $event"
            @retry="refetch"
            @sort="onSort"
            @row-click="openId = lineOf($event).id"
          >
            <template #empty>
              <p v-if="activeFilterCount && currentView !== 'today'">No follow-up matches these filters.</p>
              <p v-else>{{ emptyText }}</p>
            </template>
            <template #cell-problem="{ row }">
              <span class="flex flex-wrap items-center gap-2">
                <span class="font-medium text-ink">{{ lineOf(row).ruleLabel }}</span>
                <AppBadge v-if="SEVERITY_BADGE[lineOf(row).severity]" :tone="SEVERITY_BADGE[lineOf(row).severity]!.tone">{{ SEVERITY_BADGE[lineOf(row).severity]!.text }}</AppBadge>
              </span>
              <span class="block text-xs text-ink-tertiary">{{ problemDetail(lineOf(row)) }}</span>
            </template>
            <template #cell-unit="{ row }">
              <span class="block text-ink-secondary">{{ unitLabel(lineOf(row)) }}</span>
              <!-- The phone sits on the driver's line at a desk; under the touch floor it takes its own 48 px line. -->
              <span class="flex flex-wrap items-center gap-x-2">
                <span v-if="driverLabel(lineOf(row))" class="text-ink-secondary">{{ driverLabel(lineOf(row)) }}</span>
                <a
                  v-if="phoneDialString(lineOf(row).driver?.phone)"
                  :href="`tel:${phoneDialString(lineOf(row).driver?.phone)}`"
                  :class="touch ? 'min-h-12 basis-full' : ''"
                  class="inline-flex items-center text-sm font-medium text-link hover:text-link-hover"
                  @click.stop
                >
                  {{ formatPhone(lineOf(row).driver?.phone) }}
                </a>
              </span>
            </template>
            <template #cell-lastAt="{ value }">
              <span class="text-ink-secondary">{{ agoLabel(String(value), now) }}</span>
            </template>
            <template #cell-state="{ row }">
              <AppBadge :tone="stateBadge(lineOf(row)).tone">{{ stateBadge(lineOf(row)).text }}</AppBadge>
              <span v-if="workflowNote(lineOf(row))" class="block text-xs text-ink-tertiary" data-test="workflow-note">{{ workflowNote(lineOf(row)) }}</span>
            </template>
            <template #footer>
              <TablePagination :page="page" :page-size="PAGE_SIZE" :total="rows.length" :loading="isFetching" @update:page="page = $event" />
            </template>
          </DataTable>
        </DataWorkspace>
    </section>

    <SideColumn v-if="docked" id="follow-up" label="The open follow-up" :spec="COLUMN" :open="columnOpen" @close="openId = null">
      <FollowUpPane v-if="shownId" :key="shownId" :id="shownId" @close="openId = null" />
    </SideColumn>
    <FollowUpDrawer :id="docked ? null : openId" @close="openId = null" />
    <FollowUpGroupDrawer
      :open="openPerson !== null"
      :title="openPerson?.name ?? 'Driver'"
      description="Every open follow-up this driver is the call for."
      :lines="openPerson?.lines ?? []"
      :phone="openPerson?.phone"
      @close="personKey = null"
      @done="personKey = null"
      @open-line="openFromGroup"
    />
    <FollowUpGroupDrawer
      :open="bulkOpen && tickedLines.length > 0"
      :title="`${tickedLines.length} follow-ups`"
      description="One act for every follow-up ticked — all saved, or none."
      :lines="tickedLines"
      @close="bulkOpen = false"
      @done="bulkDone"
      @open-line="openFromGroup"
    />
  </div>
</template>
