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
  failed: boolean;
}
const rows = computed<Row[]>(() =>
  (list.data.value?.playbooks ?? []).map((item, i) => {
    const q = views.value[i];
    return { key: item.key, item, view: q?.data as OpsPlaybookSettingsView | undefined, failed: Boolean(q?.error) };
  }),
);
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
      :loading="list.isLoading.value"
      :error="list.error.value"
      error-text="Could not list the automations."
      loading-text="Loading the automations…"
      :retrying="list.isFetching.value"
      @retry="list.refetch()"
    >
      <!-- ui-adoption: unpaged — one row per automation the runner loads; a handful at most. -->
      <DataTable :columns="columns" :rows="rows" row-key="key" empty-text="No automations run for your company yet." data-test="automations-table">
        <template #cell-name="{ row }">
          <RouterLink :to="pageOf(r(row).key)" class="font-medium text-link hover:text-link-hover" :data-test="`automation-${r(row).key}`">{{ r(row).item.label }}</RouterLink>
        </template>
        <template #cell-switch="{ row }">
          <OpsSwitchButtons v-if="r(row).view" :view="r(row).view!" :name="r(row).item.label" />
          <span v-else-if="r(row).failed" class="text-sm text-danger-text">Could not load</span>
          <span v-else class="text-sm text-ink-muted">Loading…</span>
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
