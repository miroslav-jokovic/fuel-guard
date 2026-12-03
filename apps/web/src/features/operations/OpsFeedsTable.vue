<script setup lang="ts">
import { AppBadge, DataTable, type DataTableColumn } from "@silvicom/ui";
import type { OperationsConnector, OperationsPlaybook } from "@silvicom/shared";
import { formatDateTime } from "@/lib/format";
import { FEED_STATE_WORDS } from "./overviewWords";

/**
 * The data feeds the automatic checks read, on the Operations page (D-ORC27, D-ORC36). Each is the feed pulse's
 * own words (the same sentence `/samsara/feed-pulse` and the briefing carry) beside the engine's breaker for it:
 * while the breaker is open every run that reads the feed holds instead of acting on stale data. Worst first, as the
 * API orders them. Only the feeds a loaded check reads are listed — a feed no check reads cannot pause one.
 */
const props = defineProps<{ connectors: readonly OperationsConnector[]; playbooks: readonly OperationsPlaybook[] }>();

const columns: DataTableColumn[] = [
  { key: "label", label: "Feed", card: "title" },
  { key: "state", label: "State", card: "status" },
  { key: "lead", label: "Last data", card: "sentence" },
  { key: "breakerOpen", label: "Checks", card: "meta" },
];
const c = (row: unknown) => row as OperationsConnector;
const names = (keys: readonly string[]) => keys.map((k) => props.playbooks.find((p) => p.key === k)?.label ?? k).join(", ");
</script>

<template>
  <!-- ui-adoption: unpaged — one row per feed a check reads; Samsara has nine tiers in all. -->
  <DataTable :columns="columns" :rows="[...connectors]" row-key="source" empty-text="The checks read no data feeds yet." data-test="ops-feeds">
    <template #cell-label="{ row }"><span class="font-medium text-ink">{{ c(row).label }}</span></template>
    <template #cell-state="{ row }">
      <AppBadge :tone="FEED_STATE_WORDS[c(row).state].tone">{{ FEED_STATE_WORDS[c(row).state].label }}</AppBadge>
    </template>
    <template #cell-lead="{ row }">
      <div class="text-ink-secondary">{{ c(row).lead }}</div>
      <div v-if="c(row).lastSuccessAt" class="mt-1 text-xs text-ink-muted">Last arrived {{ formatDateTime(c(row).lastSuccessAt!) }}</div>
    </template>
    <template #cell-breakerOpen="{ row }">
      <AppBadge v-if="c(row).breakerOpen" tone="danger">Paused: data too old</AppBadge>
      <span v-else class="text-ink-secondary">Running</span>
      <div class="mt-1 text-xs text-ink-muted">Read by {{ names(c(row).readBy) }}</div>
    </template>
  </DataTable>
</template>
