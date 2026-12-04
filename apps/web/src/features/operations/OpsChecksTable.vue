<script setup lang="ts">
import { AppBadge, DataTable, type DataTableColumn } from "@silvicom/ui";
import type { OperationsPlaybook } from "@silvicom/shared";
import { useOpens } from "@/composables/useOpens";
import { formatDateTime } from "@/lib/format";
import { OPS_MODE_WORDS } from "./opsWords";
import { MODE_TONE, deskLink, listsWords } from "./overviewWords";

/**
 * Each automatic check on the Operations page (D-ORC28, D-ORC26, D-ORC33): how far it may go and on which trucks,
 * what it did since the carrier's day began, how many prepared actions wait for a person on the desk, and whether
 * the harm breaker put it back to Shadow (`watch`). Its settings and its review are links, shown exactly when they open for
 * this reader (`useOpens`, SP5): the settings are the admin's, the review the owning section's managers'.
 */
defineProps<{ playbooks: readonly OperationsPlaybook[] }>();
const opens = useOpens();

const columns: DataTableColumn[] = [
  { key: "label", label: "Check", card: "title" },
  { key: "mode", label: "Mode", card: "status" },
  { key: "today", label: "Today", card: "sentence" },
  { key: "awaitingConfirm", label: "Waiting to confirm", numeric: true, card: "meta" },
  { key: "harmBreaker", label: "Harm breaker", card: "meta" },
];
const p = (r: unknown) => r as OperationsPlaybook;
const settingsLink = (key: string) => ({ path: "/settings/operations", query: { playbook: key } });
const reviewLink = (key: string) => ({ path: "/operations/review", query: { playbook: key } });
</script>

<template>
  <!-- ui-adoption: unpaged — one row per automatic check the runner loads; a handful at most. -->
  <DataTable :columns="columns" :rows="[...playbooks]" row-key="key" empty-text="No automatic checks are running for your company yet." data-test="ops-checks">
    <template #cell-label="{ row }">
      <div class="font-medium text-ink">{{ p(row).label }}</div>
      <div class="mt-1 flex flex-wrap gap-x-3 text-xs">
        <RouterLink v-if="opens(settingsLink(p(row).key))" :to="settingsLink(p(row).key)" class="font-medium text-link hover:text-link-hover">Settings</RouterLink>
        <RouterLink v-if="opens(reviewLink(p(row).key))" :to="reviewLink(p(row).key)" class="font-medium text-link hover:text-link-hover">Review decisions</RouterLink>
      </div>
    </template>
    <template #cell-mode="{ row }">
      <AppBadge :tone="MODE_TONE[p(row).mode]">{{ OPS_MODE_WORDS[p(row).mode].label }}</AppBadge>
      <div class="mt-1 text-xs text-ink-muted">{{ listsWords(p(row)) }}</div>
    </template>
    <template #cell-today="{ row }">
      <span class="text-ink-secondary" data-test="ops-check-today">
        {{ p(row).today.runs }} started · {{ p(row).today.wouldAct }} would act · {{ p(row).today.acted }} acted · {{ p(row).today.held }} held
      </span>
    </template>
    <template #cell-awaitingConfirm="{ row }">
      <RouterLink
        v-if="p(row).awaitingConfirm > 0 && opens(deskLink(p(row).caseCategory))"
        :to="deskLink(p(row).caseCategory)"
        class="font-medium text-link hover:text-link-hover"
        data-test="ops-check-confirm"
      >{{ p(row).awaitingConfirm }}</RouterLink>
      <span v-else>{{ p(row).awaitingConfirm }}</span>
    </template>
    <template #cell-harmBreaker="{ row }">
      <AppBadge v-if="p(row).harmBreaker.lowered" tone="danger">Tripped: back in Shadow</AppBadge>
      <span v-else class="text-ink-secondary">Not tripped</span>
      <div v-if="p(row).harmBreaker.lastTrippedAt" class="mt-1 text-xs text-ink-muted">
        Last tripped {{ formatDateTime(p(row).harmBreaker.lastTrippedAt!) }}
      </div>
    </template>
  </DataTable>
</template>
