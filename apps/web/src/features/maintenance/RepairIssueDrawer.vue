<script setup lang="ts">
import { computed } from "vue";
import { AppButton, FactList } from "@silvicom/ui";
import type { RepairCanWaitIssueDto } from "@silvicom/shared";
import SlideOver from "@/components/SlideOver.vue";
import { formatDateTime } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import { useApproveCanWaitIssue, useCanApproveWorkOrders } from "@/features/maintenance/useRepairWorkOrders";
import { repairIssuePriorityWords, repairUnitLabel } from "@/features/maintenance/repairWorkOrderWords";

/**
 * One proposed FleetPal issue (REPAIR-WORKER-PLAN D-RW56): the words FleetPal will get, exactly (R#5), and the
 * approval. Nothing is edited here — the proposal is 0753's event, stored once and never changed; an approver who
 * disagrees with it leaves it, and the breakdown case on Follow-ups is where it is worked instead.
 *
 * The component is FleetPal's VMRS component id as the worker proposed it: 360 reads no component names until lane
 * F's `searchComponents` lands (the same wait as the draft's component picker, W#6).
 *
 * Approving names the case's version this screen read (0753 locks it): somebody else's change in between is answered
 * in words and the list reloads — never an approval of something the person did not see.
 */
const props = defineProps<{ issue: RepairCanWaitIssueDto | null }>();
const emit = defineEmits<{ close: [] }>();
const canApprove = useCanApproveWorkOrders();
const approve = useApproveCanWaitIssue();
const toast = useToastStore();

const facts = computed(() => {
  const i = props.issue;
  if (!i) return [];
  return [
    { label: "Unit", value: repairUnitLabel(i) },
    { label: "Priority", value: repairIssuePriorityWords(i.priority) },
    { label: "VMRS component", value: i.component },
    { label: "Proposed", value: formatDateTime(i.proposedAt) },
  ];
});

async function onApprove() {
  const i = props.issue;
  if (!i) return;
  try {
    await approve.mutateAsync({ breakdownId: i.breakdownId, version: i.version });
    toast.success(`Approved — ${repairUnitLabel(i)}'s issue goes to FleetPal`);
    emit("close");
  } catch (e) {
    toast.error("Could not approve the FleetPal issue", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <SlideOver :open="!!issue" size="md" :title="issue ? `FleetPal issue for ${repairUnitLabel(issue)}` : 'FleetPal issue'" @close="emit('close')">
    <div v-if="issue" class="space-y-6">
      <section aria-labelledby="rwi-issue">
        <h3 id="rwi-issue" class="text-sm font-semibold text-ink">{{ issue.name }}</h3>
        <p class="mt-1 text-sm text-ink-muted">The road worker found this can wait for the shop. Approving it logs this issue in FleetPal, worded exactly as below.</p>
        <p v-if="issue.description" class="mt-3 whitespace-pre-line text-sm text-ink">{{ issue.description }}</p>
        <div class="mt-3"><FactList :facts="facts" :columns="2" /></div>
      </section>
    </div>
    <template #footer>
      <AppButton variant="ghost" :disabled="approve.isPending.value" @click="emit('close')">Close</AppButton>
      <AppButton v-if="canApprove" variant="primary" :disabled="approve.isPending.value" @click="onApprove">
        {{ approve.isPending.value ? "Approving…" : "Approve" }}
      </AppButton>
    </template>
  </SlideOver>
</template>
