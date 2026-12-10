<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRouter } from "vue-router";
import {
  AppButton as BaseButton,
  AppCallout,
  useQueryState,
  SORT_DIRECTIONS,
  useUrlSort,
  DataWorkspace,
  FilterBar,
  DataTable,
  type DataTableColumn,
  TablePagination,
  sortRows,
  AppTabs,
  AppIcon,
  StatCard,
} from "@silvicom/ui";
import { ArrowUpTrayIcon, CheckCircleIcon, ExclamationTriangleIcon, RoadIcon, UserIcon } from "@silvicom/ui/icons";
import {
  ROADSIDE_INSPECTION_KINDS,
  ROADSIDE_OOS_KINDS,
  VIOLATION_CATEGORY_NAMES,
  hasOosOf,
  inspectionLevelLabel,
  isCalendarDay,
  isCleanInspection,
  isInspectionOfKind,
  roadsideStats,
  type RoadsideInspectionDto,
  type RoadsideInspectionKind,
  type RoadsideInspectionWorkDto,
  type RoadsideOosKind,
  type RoadsideRate,
  matchesRecordSearch,
  ROADSIDE_INSPECTIONS_QUERY_KEYS,
} from "@silvicom/shared";
import PageHeader from "@/components/ui/PageHeader.vue";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import DateRangeFilter from "@/components/DateRangeFilter.vue";
import { useUnitOptions } from "@/composables/useRosterOptions";
import { useRoadsideFeedQuery, useRoadsideInspectionsQuery, useRoadsideWorkQuery, type OpenDayRange } from "@/features/roadside/useRoadsideInspections";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import BulkReportUploadDrawer from "@/features/roadside/BulkReportUploadDrawer.vue";
import { useSessionStore } from "@/stores/session";
import { roadsideFeedSentence } from "@/features/roadside/feedFreshness";
import { useOrgTimezone } from "@/composables/useOrgTimezone";
import { formatDate } from "@/lib/format";

/**
 * Roadside inspections — every inspection FMCSA records against our USDOT number, newest first
 * (INSPECTION-CHALLENGE-PLAN §6, the Inspections inbox's first slice; FLEET-MANAGER-HOME-PLAN Q-FM7 (a)).
 *
 * ── IT IS THE LIST BEHIND THE ROADSIDE CARD, SO ITS FILTERS ARE THE CARD'S ─────────────────────
 * The Operations tab's card (IC16) says "Vehicle out-of-service rate 17% — 4 of 23 vehicle inspections" and
 * links to `?view=all&from=…&to=…&oos=vehicle&insp=vehicle`; D-FM9 holds that the page then shows exactly
 * those 4. The range is the card's own days; the filters are `hasOosOf`, `isInspectionOfKind` and
 * `isCleanInspection`, the predicates `roadsideStats` counted with, and the strip above the table is that
 * same function over the range shown. Nothing is restated here.
 *
 * ── WHAT IS NOT HERE YET ───────────────────────────────────────────────────────────────────────
 * The inbox's "has candidate" and "needs task" filters, the driver column and the SMS weight columns
 * belong to IC4–IC6 (cases, attribution, impact). A row opens `RoadsideInspectionPage` — the report's
 * units, violations and court results; its cases and evidence come with IC6. The driver filter waits
 * on attribution (D-IC7), because a guessed driver is the thing that plan forbids.
 *
 * ── UNITS ARE SHOWN AS THE OFFICER WROTE THEM ──────────────────────────────────────────────────
 * A unit the projection could not tie to exactly one truck or trailer of ours says so, rather than
 * dropping out or borrowing a near match (D-IC7; about 229 of them, Q-IC8).
 */

const PAGE_SIZE = 25;

const OOS_LABEL: Record<RoadsideOosKind, string> = { driver: "Driver", vehicle: "Vehicle", hazmat: "Hazmat" };
const oosOptions = ROADSIDE_OOS_KINDS.map((k) => ({ value: k, label: OOS_LABEL[k] }));
const KIND_LABEL: Record<RoadsideInspectionKind, string> = { vehicle: "Vehicle inspections (Level 1, 2, 5, 6)", driver: "Driver inspections (Level 1, 2, 3, 6)" };
const kindOptions = ROADSIDE_INSPECTION_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }));
const resultOptions = [{ value: "1", label: "Clean — no violation" }];

const qs = useQueryState();
/**
 * "Needs action" first (Q-IC17, owner 2026-10-19): the inspections with a step open on `roadsideNextSteps`,
 * the most urgent first. "All" is the record; the Roadside card's figures link to it (`view=all`), because
 * each is the length of the whole list it opens (D-FM7).
 */
const VIEWS = ["needs", "all"] as const;
const view = qs.param(ROADSIDE_INSPECTIONS_QUERY_KEYS.view, VIEWS, "needs");
/**
 * The units themselves, by OUR truck or trailer id — the roster row 0458 tied each inspected unit to
 * (`roadsideInspectionsLinkContract.ts`). ⌘K's "848 → Roadside inspections" opens here on truck 848's
 * record, not on every report whose printed company number holds "848" (Q-SB5).
 */
const unitIds = computed<string[]>({
  get: () => qs.list(ROADSIDE_INSPECTIONS_QUERY_KEYS.units),
  set: (v) => qs.set({ [ROADSIDE_INSPECTIONS_QUERY_KEYS.units]: v.length ? v.join(",") : undefined }),
});
const unitOptions = useUnitOptions();
const search = qs.param("search");
// The range: the whole record until the reader picks days, or arrives from the card with its own.
const fromParam = qs.param("from");
const toParam = qs.param("to");
const oos = qs.param("oos", ROADSIDE_OOS_KINDS);
const insp = qs.param("insp", ROADSIDE_INSPECTION_KINDS);
const clean = qs.param("clean", ["1"]);
const category = qs.param("category");
const activeFilterCount = computed(() => [search.value.trim(), unitIds.value.length ? "units" : "", fromParam.value || toParam.value, oos.value, insp.value, clean.value, category.value].filter(Boolean).length);

const { zone } = useOrgTimezone();
const day = (v: string) => (isCalendarDay(v) ? v : null);
const range = computed<OpenDayRange>(() => ({ from: day(fromParam.value), to: day(toParam.value) }));
const inspections = useRoadsideInspectionsQuery(range);
// How current FMCSA's record is (IC1c) — its own small read, apart from any statistics.
const { data: feed } = useRoadsideFeedQuery();
const work = useRoadsideWorkQuery(range);
// Filing needs the safety section's manage level, which the API checks; the button only follows it.
const session = useSessionStore();
const canFile = computed(() => session.can("safety"));
const uploading = ref(false);
// The upload's choices: the whole record, read only once the drawer is opened (until then the same key as the
// list, so no second read). "Waiting for its report" is known for the period shown; the rest list after it.
const allRange = computed<OpenDayRange>(() => (uploading.value ? { from: null, to: null } : range.value));
const allInspections = useRoadsideInspectionsQuery(allRange);
const workOf = computed(() => new Map((work.data.value ?? []).map((w) => [w.id, w])));
const freshness = computed(() => (feed.value ? roadsideFeedSentence(feed.value, zone.value) : null));

/** The strip above the table: `roadsideStats` over the range shown — the Operations card's own figures for those days. */
const stats = computed(() => (inspections.data.value ? roadsideStats(inspections.data.value, work.data.value ? workOf.value : null) : null));
const pct = (r: RoadsideRate | undefined) => (r?.share == null ? "—" : `${Math.round(r.share * 100)}%`);
const statSub = (r: RoadsideRate | undefined, what: string) => (r ? `${r.count} of ${r.of} ${what}` : what);
const categoryOptions = computed(() => {
  const seen = new Set((work.data.value ?? []).flatMap((w) => w.categories));
  if (category.value) seen.add(Number(category.value));
  return [...seen]
    .map((id) => ({ value: String(id), label: VIOLATION_CATEGORY_NAMES[id] ?? `Category ${id}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
});

const unitLabel = (u: NonNullable<RoadsideInspectionDto["units"]>[number]) =>
  u.companyNumber ?? (u.plate ? `${u.plate}${u.plateState ? ` (${u.plateState})` : ""}` : "—");
const oosText = (i: RoadsideInspectionDto) =>
  ROADSIDE_OOS_KINDS.filter((k) => hasOosOf(i, k)).map((k) => OOS_LABEL[k]).join(" · ");

type Row = RoadsideInspectionDto & {
  oosOrders: number;
  work: RoadsideInspectionWorkDto | null;
  /** For sorting: the CSA points today, and how urgent the next step is (overdue first, then soonest due). */
  points: number | null;
  urgency: number;
};
/** Overdue days count down from the most overdue; an undated open step after every dated one; nothing open last. */
const urgencyOf = (w: RoadsideInspectionWorkDto | null) =>
  !w?.next ? Number.MAX_SAFE_INTEGER : !w.next.clock ? Number.MAX_SAFE_INTEGER - 1 : w.next.clock.overdue ? -w.next.clock.days : w.next.clock.days;
const rows = computed<Row[]>(() => {
  const kind = oos.value as RoadsideOosKind | "";
  const counted = insp.value as RoadsideInspectionKind | "";
  const cat = category.value ? Number(category.value) : null;
  const units = new Set(unitIds.value);
  const found = (inspections.data.value ?? [])
    .filter((i) => !units.size || (i.units ?? []).some((u) => (u.vehicleId != null && units.has(u.vehicleId)) || (u.trailerId != null && units.has(u.trailerId))))
    .filter((i) => !kind || hasOosOf(i, kind))
    .filter((i) => !counted || isInspectionOfKind(i, counted))
    .filter((i) => !clean.value || isCleanInspection(i))
    .filter((i) => cat == null || (workOf.value.get(i.id)?.categories ?? []).includes(cat))
    // The driver is searched because the Driver column shows him (small-screen page audit 2026-11-28).
    .filter((i) =>
      matchesRecordSearch(search.value, {
        names: [i.reportState, i.locationDesc, workOf.value.get(i.id)?.driver?.name],
        ids: [i.reportNumber, ...(i.units ?? []).map((u) => u.plate)],
        units: (i.units ?? []).map((u) => u.companyNumber),
      }),
    )
    // How many kinds carry an order, for sorting only: the kinds overlap, so this is not a count of orders.
    .map((i) => {
      const w = workOf.value.get(i.id) ?? null;
      return { ...i, oosOrders: ROADSIDE_OOS_KINDS.filter((k) => hasOosOf(i, k)).length, work: w, points: w?.points ?? null, urgency: urgencyOf(w) };
    });
  const shown = view.value === "needs" ? found.filter((r) => (r.work?.open.total ?? 0) > 0) : found;
  // Needs action reads most urgent first until the reader sorts by a column themselves.
  if (view.value === "needs" && !sort.value.key) return [...shown].sort((a, b) => a.urgency - b.urgency || (b.inspectionDate ?? "").localeCompare(a.inspectionDate ?? ""));
  return sortRows(shown, sort.value);
});

const page = qs.page();
const pageRows = computed(() => rows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));

// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const COLUMNS: DataTableColumn[] = [
  { key: "inspectionDate", label: "Date", sortable: true, width: "sm", card: "meta" },
  { key: "reportNumber", label: "Report", cellClass: "font-medium text-ink", width: "md", card: "title" },
  { key: "reportState", label: "State", sortable: true, cellClass: "text-ink-secondary", width: "xs", card: "detail" },
  { key: "level", label: "Level", sortable: true, width: "md", card: "detail" },
  { key: "locationDesc", label: "Location", card: "detail" },
  { key: "units", label: "Units", width: "md", card: "detail" },
  { key: "next", label: "Next step", width: "xl", card: "sentence" },
  { key: "driver", label: "Driver", width: "md", card: "sentence" },
  { key: "violations", label: "Violations", sortable: true, numeric: true, width: "sm", card: "figure" },
  { key: "points", label: "CSA points", sortable: true, numeric: true, width: "sm", card: "figure" },
  { key: "oosOrders", label: "Out of service", sortable: true, width: "md", card: "figure" },
];
const needsCount = computed(() => (work.data.value ?? []).filter((w) => w.open.total > 0).length);
const tabs = computed(() => [
  { value: "needs", label: "Needs action", badge: work.data.value ? needsCount.value || undefined : undefined },
  { value: "all", label: "All" },
]);
const OWNER = { safety: "Safety", maintenance: "Maintenance" } as const;
const DRIVER_BY = { samsara: "from Samsara", report: "by the report", person: "confirmed" } as const;
/** "Due 10/21/2026 · 2 days left" or "3 days overdue", for the Next step cell. */
function dueLine(w: RoadsideInspectionWorkDto): { text: string; tone: string } | null {
  const c = w.next?.clock;
  if (!c || !w.next?.dueOn) return null;
  if (c.overdue) return { text: `${c.days} ${c.days === 1 ? "day" : "days"} overdue`, tone: "text-danger-700 font-medium" };
  return { text: `Due ${formatDate(w.next.dueOn)} · ${c.days === 0 ? "today" : `${c.days} ${c.days === 1 ? "day" : "days"} left`}`, tone: c.days <= 3 ? "text-warning-700" : "text-ink-muted" };
}
const { sort, onSort } = useUrlSort(
  qs.param("sort", COLUMNS.filter((c) => c.sortable).map((c) => c.key)),
  qs.param("dir", SORT_DIRECTIONS),
);
// The unit ids as one string: `qs.list` answers a new array on every URL write, and resetting the page is
// one, so watching the array itself would reset the page forever.
watch([view, search, () => unitIds.value.join(","), fromParam, toParam, oos, insp, clean, category, () => sort.value.key, () => sort.value.dir], () => (page.value = 1));

const clearAll = () => qs.set({ search: undefined, [ROADSIDE_INSPECTIONS_QUERY_KEYS.units]: undefined, from: undefined, to: undefined, oos: undefined, insp: undefined, clean: undefined, category: undefined });

// A real page rather than a drawer, so it can be linked and Back keeps this list's filters (§5.7).
const router = useRouter();
const openInspection = (row: Row) => void router.push({ name: "roadside-inspection", params: { id: row.id } });
</script>

<template>
  <div class="space-y-6">
    <PageHeader description="Every roadside inspection on our FMCSA record. From FMCSA's public data, refreshed when FMCSA publishes.">
      <template v-if="canFile" #actions>
        <BaseButton variant="primary" data-test="bulk-open" @click="uploading = true">
          <AppIcon :icon="ArrowUpTrayIcon" class="-ml-0.5 size-5" aria-hidden="true" /> Upload officer's reports
        </BaseButton>
      </template>
    </PageHeader>
    <!-- The whole record, not the period shown: a report may be for an inspection outside the filter. -->
    <BulkReportUploadDrawer :open="uploading" :inspections="allInspections.data.value ?? []" :work="workOf" @close="uploading = false" />
    <AppCallout v-if="freshness?.late" tone="caution" data-test="feed">{{ freshness.text }}</AppCallout>
    <p v-else-if="freshness" class="-mt-3 text-xs text-ink-tertiary" data-test="feed">{{ freshness.text }}</p>

    <!-- The range's statistics, `roadsideStats` — the Operations card's figures for the days shown. -->
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="roadside-stats">
      <StatCard
        label="Inspections"
        :value="stats?.inspections ?? '—'"
        :sub="range.from || range.to ? 'in the range shown' : 'on our FMCSA record'"
        :icon="RoadIcon"
        tone="info"
        :loading="inspections.isLoading.value"
        :error="inspections.isError.value ? 'Could not load the roadside inspections.' : null"
        @retry="inspections.refetch()"
      />
      <StatCard
        label="Clean"
        :value="pct(stats?.clean)"
        :sub="statSub(stats?.clean, 'with no violation')"
        :icon="CheckCircleIcon"
        tone="success"
        :loading="inspections.isLoading.value"
        :error="inspections.isError.value ? 'Could not load the roadside inspections.' : null"
        @retry="inspections.refetch()"
      />
      <StatCard
        label="Vehicle out-of-service rate"
        :value="pct(stats?.vehicleOos)"
        :sub="statSub(stats?.vehicleOos, 'vehicle inspections')"
        :icon="ExclamationTriangleIcon"
        tone="danger"
        :loading="inspections.isLoading.value"
        :error="inspections.isError.value ? 'Could not load the roadside inspections.' : null"
        @retry="inspections.refetch()"
      />
      <StatCard
        label="Driver out-of-service rate"
        :value="pct(stats?.driverOos)"
        :sub="statSub(stats?.driverOos, 'driver inspections')"
        :icon="UserIcon"
        tone="warning"
        :loading="inspections.isLoading.value"
        :error="inspections.isError.value ? 'Could not load the roadside inspections.' : null"
        @retry="inspections.refetch()"
      />
    </div>

    <AppTabs v-model="view" :tabs="tabs" label="Roadside inspections" />

    <DataWorkspace>
      <FilterBar
        v-model:search="search"
        embedded
        search-placeholder="Search report, state, location or unit…"
        :count="rows.length"
        count-label="roadside inspections"
        :active-count="activeFilterCount"
        :more-count="[clean, category].filter(Boolean).length"
        @clear-all="clearAll"
      >
        <template #filters>
          <DateRangeFilter :from="fromParam || undefined" :to="toParam || undefined" @update:from="(v) => (fromParam = v ?? '')" @update:to="(v) => (toParam = v ?? '')" />
          <FilterSelect v-model="unitIds" label="Units" :options="unitOptions" multiple />
          <FilterSelect v-model="oos" label="Out of service" :options="oosOptions" />
          <FilterSelect v-model="insp" label="Inspection type" :options="kindOptions" />
        </template>
        <!-- The card's two other doors (IC16): set by its links, rarely by hand, so behind "Filters". -->
        <template #more>
          <div class="space-y-3">
            <FilterSelect v-model="clean" label="Result" :options="resultOptions" />
            <FilterSelect v-model="category" label="Violation category" :options="categoryOptions" />
          </div>
        </template>
      </FilterBar>

      <DataTable
        embedded
        :columns="COLUMNS"
        :rows="pageRows"
        row-key="id"
        :loading="inspections.isLoading.value || (view === 'needs' && work.isLoading.value)"
        :error="
          inspections.isError.value
            ? 'Could not load the roadside inspections.'
            : view === 'needs' && work.isError.value
              ? 'Could not work out what is left on the roadside inspections.'
              : null
        "
        :sort="sort"
        :row-class="() => 'cursor-pointer'"
        @sort="onSort"
        @retry="() => (inspections.isError.value ? inspections.refetch() : work.refetch())"
        @row-click="openInspection"
      >
        <template #cell-inspectionDate="{ value }">{{ value ? formatDate(value) : "—" }}</template>
        <template #cell-reportNumber="{ row }">
          <BaseButton variant="link" :to="{ name: 'roadside-inspection', params: { id: (row as Row).id } }" class="font-medium" @click.stop>
            {{ (row as Row).reportNumber ?? "Open" }}
          </BaseButton>
        </template>
        <template #cell-reportState="{ value }">{{ value ?? "—" }}</template>
        <template #cell-level="{ value }">{{ inspectionLevelLabel(value as number | null) ?? "—" }}</template>
        <template #cell-locationDesc="{ value }">
          <span v-if="value" class="line-clamp-2">{{ value }}</span>
          <span v-else class="text-ink-tertiary">—</span>
        </template>
        <template #cell-units="{ row }">
          <span v-if="!(row as Row).units?.length" class="text-ink-tertiary">—</span>
          <span v-for="(u, n) in (row as Row).units" v-else :key="n" class="mr-2 inline-block whitespace-nowrap" data-test="unit">
            {{ unitLabel(u) }}<span v-if="!u.matched" class="text-ink-tertiary"> · not matched</span>
          </span>
        </template>
        <template #cell-next="{ row }">
          <template v-if="(row as Row).work?.next">
            <p class="font-medium text-ink" data-test="next-step">
              {{ (row as Row).work!.next!.title }}
              <span :class="['ml-1', BADGE_BASE, toneClass('neutral')]">{{ OWNER[(row as Row).work!.next!.owner] }}</span>
            </p>
            <p v-if="dueLine((row as Row).work!)" :class="['text-xs', dueLine((row as Row).work!)!.tone]">{{ dueLine((row as Row).work!)!.text }}</p>
            <p v-if="(row as Row).work!.open.total > 1" class="text-xs text-ink-muted">and {{ (row as Row).work!.open.total - 1 }} more</p>
          </template>
          <span v-else-if="(row as Row).work" class="text-ink-tertiary" data-test="next-step">Nothing left</span>
          <span v-else class="text-ink-tertiary">—</span>
        </template>
        <template #cell-driver="{ row }">
          <template v-if="(row as Row).work?.driver">
            <span class="text-ink" data-test="driver">{{ (row as Row).work!.driver!.name }}</span>
            <p class="text-xs text-ink-muted">{{ DRIVER_BY[(row as Row).work!.driver!.by] }}</p>
          </template>
          <span v-else class="text-ink-tertiary">—</span>
        </template>
        <template #cell-points="{ row }">
          <span :class="(row as Row).points ? 'font-medium tabular-nums text-ink' : 'text-ink-tertiary'" data-test="points">{{ (row as Row).points ?? "—" }}</span>
        </template>
        <template #cell-violations="{ value }">{{ value ?? "—" }}</template>
        <template #cell-oosOrders="{ row }">
          <span v-if="oosText(row as Row)" class="font-medium text-ink" data-test="oos">{{ oosText(row as Row) }}</span>
          <span v-else class="text-ink-tertiary">None</span>
        </template>
        <template #empty>
          <p v-if="view === 'needs' && !activeFilterCount">Nothing needs action. Every recent inspection's steps are done.</p>
          <p v-else-if="activeFilterCount">No roadside inspection matches that.</p>
          <p v-else>No roadside inspections on our FMCSA record.</p>
        </template>
        <template #footer>
          <TablePagination :page="page" :page-size="PAGE_SIZE" :total="rows.length" @update:page="page = $event" />
        </template>
      </DataTable>
    </DataWorkspace>
  </div>
</template>
