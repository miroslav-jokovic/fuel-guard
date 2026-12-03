<script setup lang="ts">
import type { OnCallTextGap } from "@silvicom/shared";
import { AppButton as BaseButton } from "@silvicom/ui";
import { useToastStore } from "@/stores/toast";
import { useSendOnCallCode } from "./useAlertRouting";

/**
 * The on-call people an urgent follow-up text cannot reach (OPERATIONS-ORCHESTRATOR-PLAN Q-ORC21, ruled
 * 2026-12-03 (a)). The text goes only to a number its owner confirmed (0598), so this list is the gap said
 * out loud: the server derives it (`onCallTextGaps` — the alert's on-call door, the carrier's own
 * Permissions answers), and the page only draws it.
 *
 * "Send confirmation code" starts the person's OWN confirmation at the number on file; they finish it by
 * typing the code under My alerts, beside the consent words. Never offered for a STOP — only the person
 * may undo that — nor where the server cannot text, nor without a number on file.
 */
defineProps<{ gaps: OnCallTextGap[]; textsAvailable: boolean }>();

const send = useSendOnCallCode();
const toast = useToastStore();

const WHY: Record<OnCallTextGap["reason"], string> = {
  no_number: "No mobile number confirmed.",
  not_confirmed: "A number was given but the code was never typed back.",
  stopped: "Stopped texts. Only they can turn them on again, under My alerts.",
};

async function onSend(gap: OnCallTextGap): Promise<void> {
  try {
    const out = await send.mutateAsync(gap.userId);
    toast.success(`Code sent to ${gap.name}`, `To the number ending in ${out.last4}. They type it in under My alerts in their account menu.`);
  } catch (e) {
    toast.error(`Could not send ${gap.name} a code`, e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <div v-if="gaps.length" class="mt-3 rounded-surface border border-warning-200 bg-warning-50 p-3" data-testid="on-call-text-gaps">
    <p class="text-sm font-medium text-ink">On call, but urgent texts cannot reach them</p>
    <p class="mt-0.5 text-xs text-ink-muted">They are told on the dashboard and by email instead, and the alert moves on to the next person sooner.</p>
    <ul class="mt-2 space-y-2">
      <li v-for="gap in gaps" :key="gap.userId" class="flex flex-wrap items-center justify-between gap-2" :data-testid="`on-call-gap-${gap.userId}`">
        <div>
          <span class="text-sm font-medium text-ink">{{ gap.name }}</span>
          <span class="block text-xs text-ink-muted">{{ WHY[gap.reason] }}</span>
        </div>
        <BaseButton
          v-if="textsAvailable && gap.reason !== 'stopped' && gap.codeTo"
          variant="secondary"
          :disabled="send.isPending.value"
          :aria-label="`Send ${gap.name} a confirmation code to the number ending in ${gap.codeTo}`"
          @click="onSend(gap)"
        >
          Send confirmation code
        </BaseButton>
        <span v-else-if="textsAvailable && gap.reason !== 'stopped'" class="text-xs text-ink-muted">No number on file. They add one under My alerts.</span>
      </li>
    </ul>
  </div>
</template>
