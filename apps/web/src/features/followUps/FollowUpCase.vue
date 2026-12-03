<script setup lang="ts">
import { computed } from "vue";
import { ACTION_REGISTRY, formatDisplayDateTime, type FollowUpDetail } from "@silvicom/shared";
import { AppBadge, AppButton } from "@silvicom/ui";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import { caseBadge, caseFacts, messageHeading, messageStatusText, messageTone, pendingConfirm, runRows, runStateText } from "./caseRows";
import { useOpsActionDecision } from "./useFollowUps";

/**
 * A follow-up as a CASE (OPERATIONS-ORCHESTRATOR-PLAN ORC-C3): its colour and why (D-ORC9), where it came
 * from and how far its ladder climbed (D-ORC7, D-ORC22), and every message about it with what became of
 * each (D-ORC17), and the history of the playbook run working it (ORC-K4a's timeline; a rule line has no run
 * and shows no section). Part of the drawer's body, so the drawer and the two-pane detail read the same words.
 *
 * The colour is the API's (`caseColour`), shown with its reason beside it: a badge alone would say THAT a
 * case is red, and the desk exists to say why (D-ORC9's "every answer carries its reason").
 */
const props = defineProps<{ detail: FollowUpDetail }>();

const badge = computed(() => caseBadge(props.detail.line));
const facts = computed(() => caseFacts(props.detail.line));
const messages = computed(() => props.detail.communications);
const run = computed(() => props.detail.run);
const holdLabels = computed(() => props.detail.holdLabels ?? {});
const steps = computed(() => (run.value ? runRows(run.value, holdLabels.value) : []));

/**
 * Confirm or Reject the action a run prepared in `confirm` mode (ORC-C4, through ORC-K4b's route). The buttons
 * show only to whoever the API would let decide it: `manage` on the capability's own `sectionRequired`, read
 * from the registry — the same `callerCanManage` the route asks, never a role list here.
 *
 * AND only to whoever may act on this CASE (`detail.canAct`, the API's `caseAccess` answer). The on-call view
 * of another desk's urgent case is read-only (D-ORC41; Q-ORC12's follow-on is unruled, ORC-C4 log finding 4),
 * and until 2026-12-03 an on-call admin or safety manager there was still offered Confirm and Reject because
 * only the capability's section was asked. Deciding a run's step is acting on the case it works.
 */
const session = useSessionStore();
const toast = useToastStore();
const decide = useOpsActionDecision();
const pending = computed(() => (run.value ? pendingConfirm(run.value) : null));
const canDecide = computed(() => {
  const ac = pending.value ? ACTION_REGISTRY[pending.value.capability] : undefined;
  return !!ac && props.detail.canAct && session.can(ac.sectionRequired);
});
async function decideIt(decision: "confirm" | "reject") {
  if (!pending.value) return;
  try {
    await decide.mutateAsync({ actionId: pending.value.actionId, decision });
    toast.success(decision === "confirm" ? "Confirmed — the check carries on" : "Rejected — the check stops here");
  } catch (e) {
    toast.error("Could not save that", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <section aria-labelledby="fu-case" class="space-y-2" data-test="case">
    <h3 id="fu-case" class="text-sm font-semibold text-ink">Case</h3>
    <div class="flex flex-wrap items-center gap-2">
      <AppBadge :tone="badge.tone" data-test="case-colour">{{ badge.text }}</AppBadge>
      <span class="text-sm text-ink-secondary" data-test="case-reason">{{ badge.reason }}</span>
    </div>
    <ul v-if="facts.length" class="space-y-1">
      <li v-for="f in facts" :key="f.key" class="text-sm text-ink-secondary" :data-test="`case-${f.key}`">{{ f.text }}</li>
    </ul>
  </section>

  <section v-if="run" aria-labelledby="fu-run" data-test="run">
    <h3 id="fu-run" class="text-sm font-semibold text-ink">Automatic check</h3>
    <p class="mt-1 text-sm text-ink-secondary" data-test="run-state">{{ runStateText(run.run, holdLabels) }}</p>
    <div v-if="pending" class="mt-2 space-y-2" data-test="run-confirm">
      <p class="text-sm text-ink-secondary">It is waiting for a person before it goes ahead: <code class="text-xs">{{ pending.capability }}</code>.</p>
      <div v-if="canDecide" class="flex flex-wrap gap-2">
        <AppButton size="sm" variant="primary" :disabled="decide.isPending.value" data-test="run-confirm-yes" @click="decideIt('confirm')">Confirm</AppButton>
        <AppButton size="sm" variant="secondary" :disabled="decide.isPending.value" data-test="run-confirm-no" @click="decideIt('reject')">Reject</AppButton>
      </div>
      <p v-else-if="!detail.canAct" class="text-xs text-ink-tertiary">Read-only here: the desk that lists this case confirms it.</p>
      <p v-else class="text-xs text-ink-tertiary">Somebody who manages this step's section confirms it.</p>
    </div>
    <p v-if="run.truncated" class="mt-1 text-xs text-ink-muted">Showing the latest steps; the start is cut.</p>
    <ol class="mt-2 space-y-1">
      <li v-for="s in steps" :key="s.key" class="text-sm" data-test="run-step">
        <span class="text-ink-secondary">{{ s.text }}</span>
        <span class="block text-xs text-ink-tertiary">{{ s.when }}</span>
      </li>
    </ol>
  </section>

  <section aria-labelledby="fu-messages" data-test="messages">
    <h3 id="fu-messages" class="text-sm font-semibold text-ink">Messages</h3>
    <p v-if="messages.length" class="mt-1 text-sm text-ink-muted">To and from the driver about this, newest first.</p>
    <ul v-if="messages.length" class="mt-3 space-y-3">
      <li v-for="m in messages" :key="m.id" class="text-sm" data-test="message">
        <div class="flex flex-wrap items-center gap-2">
          <span class="font-medium text-ink">{{ messageHeading(m) }}</span>
          <AppBadge :tone="messageTone(m.status)">{{ messageStatusText(m) }}</AppBadge>
        </div>
        <p class="text-xs text-ink-tertiary">{{ formatDisplayDateTime(m.at) }}<template v-if="m.address"> · {{ m.address }}</template><template v-if="!m.tagged"> · not tagged to this case</template></p>
        <p v-if="m.subject" class="text-ink-secondary">{{ m.subject }}</p>
        <p class="text-ink-secondary whitespace-pre-line">{{ m.excerpt }}</p>
      </li>
    </ul>
    <p v-else class="mt-1 text-sm text-ink-muted">No messages to or from the driver since this started.</p>
  </section>
</template>
