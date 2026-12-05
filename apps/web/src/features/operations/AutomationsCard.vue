<script setup lang="ts">
import { computed } from "vue";
import { AppCard as BaseCard, DataTable, QueryState, type DataTableColumn } from "@silvicom/ui";
import type { OpsPlaybookListItem, OpsPlaybookSettingsView } from "@silvicom/shared";
import OpsSwitchButtons from "./OpsSwitchButtons.vue";
import { aiTodayWords, vehicleListWords, weekWords } from "./opsWords";
import { useOpsPlaybookList, useOpsSettingsFor } from "./useOpsSettings";

/**
 * The Automations card (OPERATIONS-ORCHESTRATOR-PLAN D-ORC57, Q-ORC36; ORC-R5b): one row per automation the runner
 * loads, each with its switch, the trucks it reaches, D-ORC58's figures for the last seven days (the same
 * `readWorkerWeeks` read as the briefing email, one reader) and the AI budget it used today — standard components only.
 * The switch on the row is the worker's own (`OpsSwitchButtons`): Off is one click and a confirm from here, On asks
 * for the password, exactly as on the worker's page. The row's name opens that page, where the truck lists, limits
 * and escalation minutes are changed.
 *
 * The list is the runner's (`GET /api/ops/playbooks`, ORC-K6), so a worker has a row exactly when it has runs, and
 * each row's figures are its settings view, read under the key its page reads (one cache, one answer).
 */
const list = useOpsPlaybookList();
const keys = computed(() => list.data.value?.playbooks.map((p) => p.key) ?? []);
const views = useOpsSettingsFor(keys);

interface Row {
  key: string;
  item: OpsPlaybookListItem;
  view: OpsPlaybookSettingsView | undefined;
}
const rows = computed<Row[]>(() =>
  (list.data.value?.playbooks ?? []).map((item, i) => ({ key: item.key, item, view: views.value[i]?.data as OpsPlaybookSettingsView | undefined })),
);
// One state for the card: the list and every row's settings, so a row is never drawn half-read (QueryState, not a
// hand-written line per cell).
const loading = computed(() => list.isLoading.value || views.value.some((q) => q.isLoading));
const error = computed(() => list.error.value ?? views.value.find((q) => q.error)?.error ?? null);
const fetching = computed(() => list.isFetching.value || views.value.some((q) => q.isFetching));
const retry = () => {
  void list.refetch();
  for (const q of views.value) void q.refetch();
};
const r = (row: unknown) => row as Row;
const pageOf = (key: string) => ({ path: "/settings/operations", query: { playbook: key } });

const columns: DataTableColumn[] = [
  { key: "name", label: "Automation", card: "title" },
  { key: "switch", label: "Switch", card: "status" },
  { key: "trucks", label: "Trucks", card: "meta" },
  { key: "week", label: "Last 7 days", card: "sentence" },
  { key: "ai", label: "AI budget used", card: "sentence" },
];
</script>

<template>
  <BaseCard as="section" aria-labelledby="automations-heading" data-test="automations">
    <h2 id="automations-heading" class="text-sm font-semibold text-ink">Automations</h2>
    <p class="mt-1 text-sm text-ink-muted">Each automation's switch, the trucks it reaches, what it did in the last seven days, and the AI budget it used today.</p>
    <!-- ui-adoption: not-a-record — the list is the runner's playbooks, not a record route. -->
    <QueryState
      class="mt-4"
      :loading="loading"
      :error="error"
      error-text="Could not load the automations."
      loading-text="Loading the automations…"
      :retrying="fetching"
      @retry="retry"
    >
      <!-- ui-adoption: unpaged — one row per automation the runner loads; a handful at most. -->
      <DataTable embedded :columns="columns" :rows="rows" row-key="key" empty-text="No automations run for your company yet." data-test="automations-table">
        <template #cell-name="{ row }">
          <RouterLink :to="pageOf(r(row).key)" class="font-medium text-link hover:text-link-hover" :data-test="`automation-${r(row).key}`">{{ r(row).item.label }}</RouterLink>
        </template>
        <template #cell-switch="{ row }">
          <OpsSwitchButtons v-if="r(row).view" :view="r(row).view!" :name="r(row).item.label" />
        </template>
        <template #cell-trucks="{ row }">
          <span v-if="r(row).view" class="text-ink-secondary" :data-test="`automation-trucks-${r(row).key}`">{{ vehicleListWords(r(row).view!.settings) }}</span>
        </template>
        <template #cell-week="{ row }">
          <span v-if="r(row).view?.week" class="text-ink-secondary" :data-test="`automation-week-${r(row).key}`">{{ weekWords(r(row).view!.week!) }}</span>
        </template>
        <template #cell-ai="{ row }">
          <span v-if="r(row).view?.aiToday" class="text-ink-secondary" :data-test="`automation-ai-${r(row).key}`">{{ aiTodayWords(r(row).view!.aiToday!) }}</span>
        </template>
      </DataTable>
    </QueryState>
  </BaseCard>
</template>
