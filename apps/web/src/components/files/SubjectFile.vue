<script setup lang="ts">
import { computed } from "vue";
import { AppCard as BaseCard, AppSegmentedControl, QueryState, useQueryState } from "@silvicom/ui";
import PaperCard from "./PaperCard.vue";
import RequirementTable, { type RequirementRow } from "./RequirementTable.vue";
import { fileSummary, paperFolders } from "./subjectFile";

/**
 * One subject's file — a driver's, a truck's or a trailer's — drawn ONE way
 * (DRIVER-PAGE-REDESIGN-PLAN §5, Q-DP1 (a), owner 2026-12-05: "the same design, just more files").
 *
 * Until this component the driver's `QualificationSection` and the unit's `UnitFileSection` were two
 * copies of one layout (group tiles → FilterBar → `RequirementTable` → drop card), 407 and 292 lines,
 * and they had already started to differ by hand (F7). The callers keep what really differs — their
 * READS (different routes and gates, D-UF5 / `withPapers`), the drawer's catalogue, the stamped release
 * a driver has and a truck does not — and hand this the rows. The layout exists here and nowhere else.
 *
 *   • A summary LINE, not tiles (Q-DD2 (a)'s ruling for the Drivers list, applied to the file too):
 *     "4 of 16 on file · 1 expiring · 11 missing". The tiles restated the rows below them.
 *   • Folders in the catalogue's group order, papers in the catalogue's order inside them. Not
 *     worst-first: a file is learned by where things are, like the binder it replaces, and the
 *     urgency already has its places — the summary line, the badge on each card, and the page's
 *     Needs attention card (plan §9, 2026-12-05 deviation from §5's "worst-first").
 *   • Every item shows, not only the ones needing attention: a file you cannot see the whole of
 *     is a checklist (F6). The old "Show all N" toggle is gone with it.
 *   • Cards by default, the old table one click away (Q-DP6 (a)); the choice is in the URL, so Back
 *     and a pasted link keep it.
 */
const props = defineProps<{
  rows: RequirementRow[];
  /** The catalogue's groups, in the order the folders stand. */
  groupLabels: Record<string, string>;
  loading: boolean;
  error: string | null;
  retrying: boolean;
  canManage: boolean | ((key: string) => boolean);
  /** A stamped copy names a driver (D-BD10); a unit's file passes false. */
  releasable: boolean;
  releasingKey: string | null;
  /** The item whose dropped scan is uploading. */
  uploadingKey: string | null;
  /**
   * The items a dropped scan may be filed as — the caller's drop list (`useDriverDropItems` /
   * `useUnitDropItems`), which already leaves out restricted kinds this reader may not file (D-DQ15).
   * Managing the file is not enough: a safety manager may record a drug test's dates where a fleet
   * manager may not file its scan, and a card offering a drop the API refuses is a broken promise.
   */
  droppable: ReadonlySet<string>;
  /** The URL namespace for the view choice — two files on one page must not share it. */
  queryPrefix: string;
  emptyText: string;
}>();
const emit = defineEmits<{
  retry: [];
  open: [key: string];
  preview: [row: RequirementRow];
  release: [row: RequirementRow];
  drop: [payload: { key: string; file: File }];
}>();

const qs = useQueryState(props.queryPrefix);
const view = qs.param("view", ["list"]);
const VIEWS = [
  { value: "", label: "Cards" },
  { value: "list", label: "List" },
] as const;
const viewModel = computed({
  get: () => view.value,
  set: (v: string) => (view.value = v === "list" ? "list" : ""),
});

const mayManage = (key: string): boolean => (typeof props.canManage === "function" ? props.canManage(key) : props.canManage);
const summary = computed(() => fileSummary(props.rows));
const folders = computed(() => paperFolders(props.rows, props.groupLabels));
const answered = computed(() => !props.loading && !props.error);
</script>

<template>
  <BaseCard padding="none" data-test="subject-file">
    <div class="flex flex-wrap items-center justify-between gap-3 border-b border-edge-subtle px-5 py-3">
      <!-- A count is printed only once its read has answered (design contract §3.3, F15). -->
      <p class="text-sm text-ink" data-test="file-summary">
        <template v-if="answered && summary">{{ summary }}</template>
        <span v-else class="text-ink-muted">&nbsp;</span>
      </p>
      <div class="flex items-center gap-2">
        <slot name="actions" />
        <AppSegmentedControl v-model="viewModel" :options="VIEWS" label="Show the file as" />
      </div>
    </div>

    <RequirementTable
      v-if="view === 'list'"
      :rows="rows"
      :loading="loading"
      :error="error"
      :retrying="retrying"
      :empty-text="emptyText"
      :releasing-key="releasingKey"
      :can-manage="canManage"
      :releasable="releasable"
      embedded
      @retry="emit('retry')"
      @open="emit('open', $event)"
      @preview="emit('preview', $event)"
      @release="emit('release', $event)"
    />

    <div v-else class="px-5 py-4">
      <QueryState
        compact
        :loading="loading"
        :error="error"
        :retrying="retrying"
        loading-text="Loading the file…"
        @retry="emit('retry')"
      >
        <p v-if="!folders.length" class="text-sm text-ink-muted">{{ emptyText }}</p>
        <!-- Folders FLOW side by side and each card has one width from sm up, so a truck's five papers in
             four folders stand on one row instead of four rows of one card each (browser pass
             2026-12-05, 1440 px: 1,500 px of height for five cards), and a driver's eleven hiring
             papers wrap within their own folder. Below sm a folder takes the row and each card is a row. -->
        <div v-else class="flex flex-wrap gap-x-8 gap-y-6">
          <section v-for="f in folders" :key="f.group" class="w-full sm:w-auto" :aria-labelledby="`${queryPrefix}-folder-${f.group}`" :data-test="`folder-${f.group}`">
            <h3 :id="`${queryPrefix}-folder-${f.group}`" class="mb-3 flex items-baseline gap-2 text-sm font-semibold text-ink">
              {{ f.label }}
              <span class="text-xs font-normal text-ink-muted">{{ f.onFile }} of {{ f.required }} on file</span>
            </h3>
            <!-- `sm:items-start`: each card keeps its own height. Stretched to the row's tallest, a short
                 missing card became a tall empty dashed box beside a thumbnail (staging walk 2026-12-05). -->
            <ul class="grid grid-cols-1 gap-3 sm:flex sm:flex-wrap sm:items-start">
              <li v-for="row in f.rows" :key="row.key" class="flex sm:w-48">
                <PaperCard
                  class="w-full"
                  :row="row"
                  :can-manage="mayManage(row.key)"
                  :can-drop="droppable.has(row.key)"
                  :releasable="releasable"
                  :releasing="releasingKey === row.key"
                  :busy="uploadingKey === row.key"
                  @open="emit('open', $event)"
                  @preview="emit('preview', $event)"
                  @release="emit('release', $event)"
                  @drop="emit('drop', $event)"
                />
              </li>
            </ul>
          </section>
        </div>
      </QueryState>
    </div>
  </BaseCard>
</template>
