<script setup lang="ts">
import { computed } from "vue";
import {
  DataTable,
  QueryState,
  TablePagination,
  useQueryState,
  type DataTableColumn,
} from "@silvicom/ui";
import { briefingTables, briefingTitle, type BriefingListItem } from "@silvicom/shared";
import PageHeader from "@/components/ui/PageHeader.vue";
import SlideOver from "@/components/SlideOver.vue";
import { BADGE_BASE } from "@/lib/badges";
import { formatDateTime } from "@/lib/format";
import {
  BRIEFING_STATUS_LABELS,
  briefingStatusClass,
  useBriefing,
  useBriefingList,
} from "@/features/operations/useBriefings";

/**
 * Briefings (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1, D-ORC25): every operations briefing this reader was
 * emailed, newest first, and each one exactly as it was sent — the summary, the figures under it, and
 * whether the email left. Read-only: a briefing is a record of what was said on a day, never edited.
 *
 * Each reader sees their OWN briefings (the API filters on the caller), because two readers can be sent
 * different figures — one without the dollars (Q-LM-F1) — and this page must never show either a figure
 * their email did not. The open briefing is in the URL (`?b=`), so a link to one is a link.
 */
const PAGE_SIZE = 20;
const qs = useQueryState();
const page = qs.page();
const openId = qs.param("b");

const list = useBriefingList();
const rows = computed<BriefingListItem[]>(() => list.data.value?.briefings ?? []);
const pageRows = computed(() =>
  rows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE),
);

const columns: DataTableColumn[] = [
  { key: "periodLabel", label: "Covers", card: "title" },
  { key: "kind", label: "Briefing", card: "sentence" },
  { key: "createdAt", label: "Sent", card: "meta" },
  { key: "status", label: "Status", card: "status" },
];

const selectedId = computed<string | null>(() => openId.value || null);
const detail = useBriefing(selectedId);
const record = computed(() => detail.data.value?.record ?? null);
/** A card shows a row's unit, then who has it, then the main figure; the rest stay in the row. */
const CARD_ROLES: DataTableColumn["card"][] = ["title", "sentence", "figure"];
/** The same lists the email carried (`briefingTables`), so the page and the inbox cannot differ. */
const tables = computed(() =>
  record.value
    ? briefingTables(record.value.view.idleTrucks, record.value.view.tires).map((t) => ({
        title: t.title,
        note: t.note,
        columns: t.head.map<DataTableColumn>((label, i) => ({
          key: `c${i}`,
          label,
          card: CARD_ROLES[i] ?? "meta",
        })),
        rows: t.rows.map((cells, ri) => ({
          id: String(ri),
          ...Object.fromEntries(cells.map((c, i) => [`c${i}`, c])),
        })),
      }))
    : [],
);
const open = (row: BriefingListItem) => (openId.value = row.id);
const close = () => (openId.value = "");
</script>

<template>
  <div class="space-y-6">
    <PageHeader
      description="The operations briefings you were emailed, newest first, each exactly as it was sent."
    />

    <!-- ui-adoption: no toolbar — a reader's own briefings, a few a week; the list pages in its footer. -->
    <DataTable
      :columns="columns"
      :rows="pageRows"
      :loading="list.isLoading.value"
      :error="list.error.value ? 'Could not load your briefings.' : null"
      :retrying="list.isFetching.value"
      empty-text="No briefings yet. The daily briefing arrives at 7:00 each morning once you are on its list in Settings › Notifications."
      @retry="list.refetch()"
      @row-click="open"
    >
      <template #cell-kind="{ row }">{{ briefingTitle(row) }}</template>
      <template #cell-createdAt="{ row }">{{
        formatDateTime(row.sentAt ?? row.createdAt)
      }}</template>
      <template #cell-status="{ row }">
        <span :class="[BADGE_BASE, briefingStatusClass(row.status)]">{{
          BRIEFING_STATUS_LABELS[row.status as keyof typeof BRIEFING_STATUS_LABELS]
        }}</span>
      </template>
      <template #footer>
        <TablePagination
          :page="page"
          :page-size="PAGE_SIZE"
          :total="rows.length"
          :loading="list.isFetching.value"
          @update:page="page = $event"
        />
      </template>
    </DataTable>

    <SlideOver
      :open="selectedId !== null"
      :title="record ? briefingTitle(record) : 'Briefing'"
      :description="record?.period.label"
      size="lg"
      @close="close"
    >
      <QueryState
        compact
        :loading="detail.isLoading.value"
        :error="detail.error.value"
        error-text="Could not open this briefing."
        loading-text="Loading the briefing…"
        :retrying="detail.isFetching.value"
        @retry="detail.refetch()"
      >
        <div v-if="record" class="space-y-6">
          <section aria-labelledby="briefing-summary">
            <h3 id="briefing-summary" class="text-sm font-semibold text-ink">Summary</h3>
            <div class="mt-3 space-y-3 text-sm text-ink">
              <p v-for="(p, i) in record.paragraphs" :key="i">{{ p }}</p>
            </div>
            <p v-if="record.prose.source === 'template'" class="mt-3 text-xs text-ink-muted">
              Written from the figures alone: the summary writer was not available when this was
              sent.
            </p>
          </section>
          <section aria-labelledby="briefing-figures">
            <h3 id="briefing-figures" class="text-sm font-semibold text-ink">The figures</h3>
            <p class="mt-1 text-sm text-ink-muted">
              Each one is the figure its own page showed when the briefing was made.
            </p>
            <ul class="mt-3 list-disc space-y-1 pl-5 text-sm text-ink">
              <li v-for="(f, i) in record.facts" :key="i">{{ f }}</li>
            </ul>
          </section>
          <section
            v-for="(t, ti) in tables"
            :key="t.title"
            :aria-labelledby="`briefing-table-${ti}`"
          >
            <h3 :id="`briefing-table-${ti}`" class="text-sm font-semibold text-ink">
              {{ t.title }}
            </h3>
            <p class="mt-1 mb-3 text-sm text-ink-muted">{{ t.note }}</p>
            <!-- ui-adoption: never-paged — a sent record's list, capped at BRIEFING_LIST_CAP rows when it was made. -->
            <!-- ui-adoption: never-empty — briefingTables only makes a list that has rows. -->
            <DataTable :columns="t.columns" :rows="t.rows" dense embedded />
          </section>
        </div>
      </QueryState>
    </SlideOver>
  </div>
</template>
