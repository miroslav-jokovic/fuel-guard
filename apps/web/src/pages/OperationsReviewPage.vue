<script setup lang="ts">
import { computed } from "vue";
import { AppBadge, AppCallout, DataTable, QueryState, StatCard, useQueryState, type DataTableColumn } from "@silvicom/ui";
import type { OpsReviewItem } from "@silvicom/shared";
import PageHeader from "@/components/ui/PageHeader.vue";
import OpsReviewDrawer from "@/features/operations/OpsReviewDrawer.vue";
import { OPS_VERDICT_WORDS, OPS_WHY_WORDS, decisionWords, playbookName } from "@/features/operations/opsWords";
import { useOpsReviewSample } from "@/features/operations/useOpsReviews";
import { formatDate, formatDateTime } from "@/lib/format";

/**
 * Review (OPERATIONS-ORCHESTRATOR-PLAN D-ORC31, Q-ORC13; ORC-R2b): one carrier day's sample of an automatic
 * check's decisions — the server's seeded draw, the same for every reviewer, so nobody chooses what is graded —
 * each read back with what the check saw and graded real, not real or can't tell. These reviews are the
 * evidence a promotion counts (D-ORC32), so the page shows how many of the day's are done and how many are left.
 *
 * Who reviews is derived by the API from the check's case category (the managers of the section that owns it);
 * a caller outside it is refused, and the page says so. The check, the day and the open decision are in the URL
 * (`?playbook=`, `?day=`, `?d=`); with no day the API answers yesterday in the carrier's zone, a closed day.
 *
 * ⚠ BLOCKED, labelled (CLAUDE.md "No workarounds"): as on Settings › Automatic checks, nothing lists the
 * playbooks, so without `?playbook=` the page says it cannot list them. Removed by lane K's
 * `GET /api/ops/playbooks` (ORC-R2b log).
 */
const qs = useQueryState();
const playbook = qs.param("playbook");
const day = qs.param("day");
const openKey = qs.param("d");
const sample = useOpsReviewSample(playbook, day);

const keyOf = (i: Pick<OpsReviewItem, "runId" | "stepKey" | "attempt">) => `${i.runId}:${i.stepKey}:${i.attempt}`;
const items = computed<OpsReviewItem[]>(() => sample.data.value?.items ?? []);
const open = computed(() => items.value.find((i) => keyOf(i) === openKey.value) ?? null);
const done = computed(() => items.value.filter((i) => i.myVerdict !== null).length);
const left = computed(() => items.value.filter((i) => i.myVerdict === null && !i.ownApproval));
const own = computed(() => items.value.filter((i) => i.ownApproval && i.myVerdict === null).length);

/** After a verdict, the next decision still to grade opens, so a day's sample is worked through in one go. */
function onSaved(saved: OpsReviewItem): void {
  const next = left.value.find((i) => keyOf(i) !== keyOf(saved));
  openKey.value = next ? keyOf(next) : "";
}

const refusal = computed(() => (sample.error.value as { code?: string } | null)?.code ?? null);
const errorText = computed(() =>
  refusal.value === "forbidden"
    ? "You do not review this check. Its decisions are reviewed by the managers of the section that owns its cases."
    : refusal.value === "no_reviewer"
      ? "No section owns this check's cases yet, so nobody can review its decisions."
      : refusal.value === "not_found"
        ? "There is no automatic check by that name."
        : "Could not load the decisions to review.",
);

const columns: DataTableColumn[] = [
  { key: "at", label: "When", card: "meta" },
  { key: "decision", label: "What it did", card: "title" },
  { key: "why", label: "Why it is here", card: "sentence" },
  { key: "verdict", label: "Your review", card: "status" },
];
const it = (r: unknown) => r as OpsReviewItem;
</script>

<template>
  <div class="space-y-6">
    <PageHeader
      :description="
        playbook
          ? `${playbookName(playbook)}: the decisions sampled from ${sample.data.value ? formatDate(sample.data.value.day) : 'yesterday'}. Your reviews are the evidence its next step is judged on.`
          : 'A day\'s sample of an automatic check\'s decisions, to judge whether each problem was real.'
      "
    />

    <AppCallout v-if="!playbook" tone="caution" data-test="ops-no-playbook">
      Open a check's review from its link. This page cannot list the automatic checks yet.
    </AppCallout>

    <!-- ui-adoption: not-a-record — the playbook and day are query parameters, not a record route. -->
    <QueryState
      v-else
      :loading="sample.isLoading.value"
      :error="sample.error.value"
      :error-text="errorText"
      loading-text="Loading the decisions to review…"
      :retrying="sample.isFetching.value"
      @retry="sample.refetch()"
    >
      <div v-if="sample.data.value" class="space-y-6">
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-3" data-test="ops-review-counts">
          <StatCard label="Done" :value="done" />
          <StatCard label="Left" :value="left.length" />
          <StatCard label="Approved by you" :value="own" sub="Someone else grades these" />
        </div>
        <AppCallout v-if="sample.data.value.truncated" tone="caution">
          This day had more decisions than one read takes, so the sample was drawn from the first ones read.
        </AppCallout>
        <!-- ui-adoption: unpaged — D-ORC31 caps a day's sample at 20 acts and 10 holds per version, plus flagged sends. -->
        <DataTable
          :columns="columns"
          :rows="items"
          :row-key="(r) => keyOf(it(r))"
          empty-text="Nothing to review for this day: the check recorded no decisions that can be graded."
          @row-click="openKey = keyOf(it($event))"
        >
          <template #cell-at="{ row }">{{ formatDateTime(it(row).at) }}</template>
          <template #cell-decision="{ row }"><span class="font-medium text-ink">{{ decisionWords(it(row)) }}</span></template>
          <template #cell-why="{ row }">
            <AppBadge :tone="OPS_WHY_WORDS[it(row).why].tone">{{ OPS_WHY_WORDS[it(row).why].label }}</AppBadge>
          </template>
          <template #cell-verdict="{ row }">
            <span v-if="it(row).myVerdict" class="text-ink-secondary">{{ OPS_VERDICT_WORDS[it(row).myVerdict!] }}</span>
            <span v-else-if="it(row).ownApproval" class="text-ink-tertiary">Approved by you</span>
            <AppBadge v-else tone="brand">To review</AppBadge>
          </template>
        </DataTable>
      </div>
    </QueryState>

    <OpsReviewDrawer :playbook="playbook" :item="open" @close="openKey = ''" @saved="onSaved" />
  </div>
</template>
