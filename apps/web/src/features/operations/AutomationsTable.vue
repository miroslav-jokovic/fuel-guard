<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import { AppBadge, AppButton, DataTable, type DataTableColumn } from "@silvicom/ui";
import { OPS_SWITCH_POSITIONS, type OpsPlaybookListItem, type OpsPlaybookSettingsView } from "@silvicom/shared";
import KebabMenu from "@/components/KebabMenu.vue";
import SettingsSection from "@/components/ui/SettingsSection.vue";
import OpsSwitchHost from "./OpsSwitchHost.vue";
import { OPS_MODE_WORDS, SWITCH_BADGE, aiTodayOwn, shadowDaysWords, vehicleListWords } from "./opsWords";
import { useOpsPlaybookList, useOpsSettingsFor } from "./useOpsSettings";
import { useOpsSwitch } from "./useOpsSwitch";

/**
 * Settings › Automations, the list (OPERATIONS-ORCHESTRATOR-PLAN D-ORC57, Q-ORC36; ORC-R5b; owner 12-05: the
 * Settings standard — Follow-up rules' shape). One row per worker the runner loads (`GET /api/ops/playbooks`, ORC-K6),
 * each cell a short value from its settings view, read under the key its page reads (one cache, one answer):
 *  · its switch as a badge, then its Shadow days ("2 of 3", ORC-I2 — seen first, because they gate On);
 *  · from D-ORC58's last seven days, closed alone and escalated (`readWorkerWeeks`, the briefing email's reader);
 *  · today's AI spend (Q-ORC36). The whole week and the shared budget are on the worker's page (`OpsWeekSection`).
 * The switch moves from the row's menu (contract §5.6), through `useOpsSwitch` — the same confirm and password step
 * as the worker's page. A row opens the worker's page, where its trucks and limits are changed.
 */
const router = useRouter();
const list = useOpsPlaybookList();
const keys = computed(() => list.data.value?.playbooks.map((p) => p.key) ?? []);
const views = useOpsSettingsFor(keys);
const switcher = useOpsSwitch();

interface Row {
  key: string;
  item: OpsPlaybookListItem;
  view: OpsPlaybookSettingsView | undefined;
}
const rows = computed<Row[]>(() =>
  (list.data.value?.playbooks ?? []).map((item, i) => ({ key: item.key, item, view: views.value[i]?.data as OpsPlaybookSettingsView | undefined })),
);
const loading = computed(() => list.isLoading.value || views.value.some((q) => q.isLoading));
const failed = computed(() => Boolean(list.error.value ?? views.value.find((q) => q.error)?.error));
const fetching = computed(() => list.isFetching.value || views.value.some((q) => q.isFetching));
const retry = () => {
  void list.refetch();
  for (const q of views.value) void q.refetch();
};
const r = (row: unknown) => row as Row;
const open = (key: string) => router.push({ path: "/settings/operations", query: { playbook: key } });
const badge = (v: OpsPlaybookSettingsView) => SWITCH_BADGE[v.switch.position ?? "none"];

// Phone cards (contract §9 rule 3, D-SM2): the name, the switch badge, three figures read down the list — Shadow days,
// closed on its own, AI today — and the rest behind the card's disclosure.
const columns: DataTableColumn[] = [
  { key: "name", label: "Worker", card: "title" },
  { key: "switch", label: "Switch", card: "status" },
  { key: "shadow", label: "Shadow days", numeric: true, card: "figure" },
  { key: "trucks", label: "Trucks", card: "detail" },
  { key: "closedAlone", label: "Closed alone", numeric: true, card: "figure" },
  { key: "escalated", label: "Escalated", numeric: true, card: "detail" },
  { key: "ai", label: "AI today", numeric: true, card: "figure" },
];
// The list carries the two figures a reader compares across workers; the worker's page has all of D-ORC58's week
// (`OpsWeekSection`), so the table fits the page at desk width as Follow-up rules does (owner 12-05).
const WEEK_KEYS = ["closedAlone", "escalated"] as const;
</script>

<template>
  <SettingsSection
    heading="title"
    title="AI workers"
    description="Each worker's switch, its days in Shadow of the 3 needed before it may be switched On, what it did in the last seven days, and the AI budget it used today. Open one to change its trucks and limits."
  >
    <!-- ui-adoption: unpaged — one row per worker the runner loads; a handful at most. -->
    <DataTable
      :columns="columns"
      :rows="rows"
      row-key="key"
      :loading="loading"
      :error="failed ? 'Could not load the automations.' : null"
      :retrying="fetching"
      empty-text="No automations run for your company yet."
      data-test="automations-table"
      @retry="retry"
      @row-click="open(r($event).key)"
    >
      <template #cell-name="{ row }">
        <span class="font-medium text-ink" :data-test="`automation-${r(row).key}`">{{ r(row).item.label }}</span>
      </template>
      <template #cell-switch="{ row }">
        <AppBadge v-if="r(row).view" :tone="badge(r(row).view!).tone" :data-test="`automation-switch-${r(row).key}`">{{ badge(r(row).view!).text }}</AppBadge>
      </template>
      <template #cell-shadow="{ row }">
        <span v-if="r(row).view?.shadowDays" :data-test="`automation-shadow-${r(row).key}`">{{ shadowDaysWords(r(row).view!.shadowDays!) }}</span>
      </template>
      <template #cell-trucks="{ row }">
        <span v-if="r(row).view" class="text-ink-secondary" :data-test="`automation-trucks-${r(row).key}`">{{ vehicleListWords(r(row).view!) }}</span>
      </template>
      <template v-for="k in WEEK_KEYS" :key="k" #[`cell-${k}`]="{ row }">
        <span v-if="r(row).view?.week" :data-test="`automation-${k}-${r(row).key}`">{{ r(row).view!.week![k] }}</span>
      </template>
      <template #cell-ai="{ row }">
        <span v-if="r(row).view?.aiToday" :data-test="`automation-ai-${r(row).key}`">{{ aiTodayOwn(r(row).view!.aiToday!) }}</span>
      </template>
      <template #actions="{ row }">
        <KebabMenu v-if="r(row).view" :trigger-label="`${r(row).item.label} actions`">
          <template v-for="p in OPS_SWITCH_POSITIONS" :key="p">
            <AppButton
              v-if="r(row).view!.switch.position !== p"
              class="kebab-item"
              :class="p === 'off' ? 'kebab-item-danger' : ''"
              :disabled="switcher.pending.value || switcher.stepUpFor.value !== null"
              :data-test="`automation-${p}-${r(row).key}`"
              @click="switcher.flip(r(row).view!, r(row).item.label, p)"
            >
              {{ p === "off" ? "Turn off" : p === "on" ? "Turn on…" : `Put in ${OPS_MODE_WORDS.watch.label}` }}
            </AppButton>
          </template>
          <AppButton class="kebab-item" @click="open(r(row).key)">Change trucks and limits…</AppButton>
        </KebabMenu>
      </template>
    </DataTable>
    <OpsSwitchHost :switcher="switcher" />
  </SettingsSection>
</template>
