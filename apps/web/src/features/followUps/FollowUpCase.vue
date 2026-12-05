<script setup lang="ts">
import { computed } from "vue";
import { ACTION_REGISTRY, canDecideHeldAction, formatDisplayDateTime, needsCall, workerProblem, type FollowUpDetail } from "@silvicom/shared";
import { formatPhone, phoneDialString } from "@/lib/format";
import { AppBadge, AppButton, AppCallout } from "@silvicom/ui";
import { PhoneIcon } from "@silvicom/ui/icons";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import { caseBadge, caseFacts, messageHeading, messageStatusText, messageTone, pendingConfirm, runRows, runStateText, TURN_HEADINGS } from "./caseRows";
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
/** The problem an AI worker handed to a person: who, and why in its own words (ORC-C5, plan §7.3). */
const raised = computed(() => (run.value ? workerProblem(run.value.steps) : null));
/**
 * The check cannot text this driver, so a person must call (ORC-C5b; D-ORC56, D-ORC92): said first, with the number
 * to call, so dispatch reads the act before the history. In Shadow it "would" need one: nothing was sent either way.
 */
const call = computed(() => (run.value && props.detail.line.status !== "closed" ? needsCall(run.value) : null));
const dial = computed(() => (props.detail.line.driver?.phone ? phoneDialString(props.detail.line.driver.phone) : null));

/**
 * Confirm or Reject the action a run prepared in `confirm` mode (ORC-C4, through ORC-K4b's route). Who may is
 * Q-ORC23's one rule, `canDecideHeldAction`, the same function the route asks: the people who MANAGE the section
 * of the desk that lists this case (its category through `FOLLOW_UP_CATEGORY_SECTION`, with the member's own
 * section claim), admins among them, and never the action's preparer. Until 2026-12-03 the buttons asked the
 * capability's `sectionRequired`, so an idling case's maintenance managers could read the held text and not
 * decide it, while a dispatcher who never opens that desk could.
 *
 * AND only to whoever may act on this CASE (`detail.canAct`, the API's `caseAccess` answer). The on-call view
 * of another desk's urgent case is read-only (D-ORC41): an on-call admin or safety manager reading a
 * maintenance case there is pointed to the desk that lists it.
 */
const session = useSessionStore();
const toast = useToastStore();
const decide = useOpsActionDecision();
const pending = computed(() => (run.value ? pendingConfirm(run.value) : null));
const canDecide = computed(() => {
  const p = pending.value;
  if (!p || !ACTION_REGISTRY[p.capability] || !props.detail.canAct) return false;
  return canDecideHeldAction(
    { role: session.role, sections: session.sections, userId: session.userId },
    { caseCategory: props.detail.line.category, principal: p.principal },
  );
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
    <!-- The contract's in-drawer notice (DESIGN-SYSTEM-CONTRACT §3.4, `AppCallout`): danger while a call is needed now,
         info in Shadow, where nothing was sent. C5b shipped it as a grey bordered box, the most urgent fact in the case
         in the least urgent shape (lane C design audit, 2026-12-05). -->
    <AppCallout v-if="call" role="status" :tone="call.shadow ? 'info' : 'danger'" :icon="PhoneIcon" data-test="case-needs-call">
      <p class="font-semibold">{{ call.shadow ? "Would need a person to call" : "Needs a person to call" }}</p>
      <p class="font-normal" data-test="case-needs-call-why">{{ call.why }}<template v-if="call.shadow"> The check is in Shadow, so nothing was sent.</template></p>
      <p v-if="detail.line.driver" class="font-normal">
        Call {{ detail.line.driver.name }}<template v-if="detail.line.driver.phone"> at
          <a v-if="dial" :href="`tel:${dial}`" class="font-semibold text-link hover:text-link-hover" data-test="case-needs-call-tel">{{ formatPhone(detail.line.driver.phone) }}</a>
          <template v-else>{{ detail.line.driver.phone }}</template></template><template v-else> — there is no phone number on the driver's record</template>.
      </p>
    </AppCallout>
    <div class="flex flex-wrap items-center gap-2">
      <AppBadge :tone="badge.tone" data-test="case-colour">{{ badge.text }}</AppBadge>
      <span class="text-sm text-ink-secondary" data-test="case-reason">{{ badge.reason }}</span>
    </div>
    <ul v-if="facts.length" class="space-y-1">
      <li v-for="f in facts" :key="f.key" class="text-sm text-ink-secondary" :data-test="`case-${f.key}`">{{ f.text }}</li>
    </ul>
    <div v-if="raised" class="space-y-1 border-l-2 border-edge-subtle pl-3" data-test="case-raised">
      <p class="text-sm text-ink-secondary">Handed to a person by {{ raised.by }}, {{ formatDisplayDateTime(raised.at) }}</p>
      <p class="text-sm text-ink" data-test="case-raised-words">“{{ raised.words }}”</p>
      <p v-if="raised.summary !== raised.words" class="text-xs text-ink-tertiary">What it saw: {{ raised.summary }}</p>
    </div>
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
      <p v-else class="text-xs text-ink-tertiary">Somebody else who manages this desk confirms it.</p>
    </div>
    <p v-if="run.truncated" class="mt-1 text-xs text-ink-muted">Showing the latest steps; the start is cut.</p>
    <ol class="mt-2 space-y-1">
      <template v-for="s in steps" :key="s.key">
        <li v-if="s.type === 'step'" class="text-sm" data-test="run-step">
          <span class="text-ink-secondary">{{ s.text }}</span>
          <span class="block text-xs text-ink-tertiary">{{ s.when }}</span>
        </li>
        <li v-else class="text-sm border-l-2 border-edge-subtle pl-3" data-test="run-turn" :data-ended="s.ended">
          <span class="font-medium text-ink">{{ TURN_HEADINGS[s.ended] }}</span>
          <span class="block text-xs text-ink-tertiary">{{ s.when }}</span>
          <ul class="mt-1 space-y-0.5">
            <li v-for="(l, n) in s.lines" :key="n" class="text-ink-secondary" data-test="run-turn-line">{{ l }}</li>
          </ul>
        </li>
      </template>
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
