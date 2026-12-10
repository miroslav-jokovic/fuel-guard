<script setup lang="ts">
import { computed, toRef } from "vue";
import { AppButton, FactList, QueryState } from "@silvicom/ui";
import { groupRunSteps, runStepText, type RepairWorkOrderDto } from "@silvicom/shared";
import SlideOver from "@/components/SlideOver.vue";
import { formatDateTime } from "@/lib/format";
import { useRepairWorkOrderRunQuery } from "@/features/maintenance/useRepairWorkOrders";
import { repairRunWords, repairUnitLabel } from "@/features/maintenance/repairWorkOrderWords";

/**
 * What the worker did with one approved order that is not in FleetPal (D-RW66 (c); MAIN's answer Q5 of 2026-12-10):
 * the `repair_work_orders` run's state in words and its steps, oldest first. Read-only — it answers "why is this
 * not in FleetPal", and the order's own drawer is where a person acts. It is a drawer on Open work orders, not a link
 * to Follow-ups: this playbook opens no case (D-RW31 deferred it), so there is no case page to link to.
 *
 * The steps read as the Follow-ups desk reads them — consecutive steps that said the same thing folded into one row
 * with a count (`groupRunSteps`), each in the desk's words (`runStepText`) with the playbook's own hold words, which
 * the API reads from the shared declaration. This playbook runs no AI worker, so there are no worker turns to show.
 */
const props = defineProps<{ order: RepairWorkOrderDto | null }>();
const emit = defineEmits<{ close: [] }>();

const id = computed(() => props.order?.id ?? "");
const run = useRepairWorkOrderRunQuery(toRef(() => id.value));

const facts = computed(() => {
  const r = run.data.value?.timeline.run;
  if (!r) return [];
  return [
    { label: "Where it stands", value: repairRunWords(r, run.data.value!.holdLabels) },
    { label: "Started", value: formatDateTime(r.createdAt) },
    { label: "Ended", value: r.endedAt ? formatDateTime(r.endedAt) : null },
  ];
});
const rows = computed(() => {
  const data = run.data.value;
  if (!data) return [];
  return groupRunSteps(data.timeline.steps).map((g, i) => ({
    key: `${i}:${g.firstAt}`,
    text: `${runStepText(g, data.holdLabels)}${g.count > 1 ? ` (×${g.count})` : ""}`,
    when: g.count > 1 ? `${formatDateTime(g.firstAt)} – ${formatDateTime(g.lastAt)}` : formatDateTime(g.firstAt),
  }));
});
</script>

<template>
  <SlideOver :open="!!order" size="lg" :title="order ? `Why ${repairUnitLabel(order)}'s work order is not in FleetPal` : 'Worker run'" @close="emit('close')">
    <QueryState :loading="run.isLoading.value" :error="run.error.value" error-text="Could not load what the worker did." @retry="() => run.refetch()">
      <div v-if="run.data.value" class="space-y-6">
        <section aria-labelledby="rwr-run">
          <h3 id="rwr-run" class="text-sm font-semibold text-ink">The worker's run</h3>
          <p class="mt-1 text-sm text-ink-muted">The order was approved, and the worker that opens it in FleetPal stopped before it was done.</p>
          <div class="mt-3"><FactList :facts="facts" :columns="2" /></div>
        </section>
        <section aria-labelledby="rwr-steps">
          <h3 id="rwr-steps" class="text-sm font-semibold text-ink">What it did</h3>
          <ol class="mt-3 divide-y divide-edge-subtle">
            <li v-for="r in rows" :key="r.key" class="flex flex-col gap-1 py-2 text-sm sm:flex-row sm:items-start sm:justify-between sm:gap-4">
              <span class="text-ink">{{ r.text }}</span>
              <span class="shrink-0 tabular-nums text-ink-muted">{{ r.when }}</span>
            </li>
          </ol>
          <p v-if="run.data.value.timeline.truncated" class="mt-2 text-sm text-ink-muted">Only the latest steps are shown.</p>
        </section>
      </div>
    </QueryState>
    <template #footer>
      <AppButton variant="ghost" @click="emit('close')">Close</AppButton>
    </template>
  </SlideOver>
</template>
