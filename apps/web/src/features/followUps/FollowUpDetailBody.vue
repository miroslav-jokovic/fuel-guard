<script setup lang="ts">
import { computed } from "vue";
import {
  FOLLOW_UP_ACTION_LABELS,
  FOLLOW_UP_CATEGORY_LABELS,
  FOLLOW_UP_OUTCOME_CODE_LABELS,
  followUpHasTruckCodes,
  formatDisplayDate,
  formatDisplayDateTime,
  type FollowUpDetail,
} from "@silvicom/shared";
import { AppBadge, AppButton, useTouchTargets } from "@silvicom/ui";
import { phoneDialString, formatPhone } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import FollowUpBills from "./FollowUpBills.vue";
import FollowUpCase from "./FollowUpCase.vue";
import FollowUpTruckCodes from "./FollowUpTruckCodes.vue";
import FollowUpWarnings from "./FollowUpWarnings.vue";
import { driverLabel, problemDetail, SEVERITY_BADGE, stateBadge, unitLabel } from "./followUpRows";

/**
 * One follow-up, read (WARNING-DESK-PLAN §4; V2 C1): who to call and how, what to say (D-WD28), the
 * records it is about (D-WD29), what Samsara said, the case's colour, source and messages (ORC-C3), the same
 * problem's earlier closes (D-WD29) and who did what. Drawn by two hosts — the drawer in one pane, the detail pane in two (D-WD31) — so both read the
 * same words. What a person RECORDS is the host's pinned footer (`FollowUpDecision`, D-WD33), never here.
 *
 * Calls only, no texts (D-WD16, until Q-TR9). Closing changes nothing in Samsara (D-WD8).
 */
const props = defineProps<{ detail: FollowUpDetail }>();
const toast = useToastStore();

const line = computed(() => props.detail.line);
const open = computed(() => line.value.status !== "closed");
const dial = computed(() => phoneDialString(line.value.driver?.phone));

/**
 * The records the line is about, each its own page (D-WD29) — only when the roster knows it: a unit or
 * driver Samsara names that the roster lacks has no page to open, and the line already says "not in
 * roster". The load at the warning's time waits for the API to name one (not in C1's data).
 */
const linksOut = computed(() => {
  const l = line.value;
  const out: { to: string; label: string }[] = [];
  if (l.driver?.id) out.push({ to: `/drivers/${l.driver.id}`, label: l.driver.name });
  if (l.truck?.id) out.push({ to: `/vehicles/${l.truck.id}`, label: `Truck ${l.truck.number}` });
  if (l.trailer?.id) out.push({ to: `/trailers/${l.trailer.id}`, label: `Trailer ${l.trailer.number}` });
  return out;
});

/** "3rd time on this trailer since 09-01, last: part replaced" — what tells a person it is no one-off. */
const historyLead = computed(() => {
  const h = props.detail.history;
  const last = h[0];
  if (!last) return null;
  const oldest = h[h.length - 1]!;
  const n = h.length + 1;
  const nth = n === 2 ? "2nd" : n === 3 ? "3rd" : `${n}th`;
  return `The ${nth} time this problem is open here since ${formatDisplayDate(oldest.closedAt)}.`;
});

async function copyPhone() {
  const phone = line.value.driver?.phone;
  if (!phone) return;
  try {
    await navigator.clipboard.writeText(formatPhone(phone));
    toast.success("Phone number copied");
  } catch {
    toast.error("Could not copy", "Select the number and copy it by hand.");
  }
}
/**
 * Links and rows here are 48 px under the touch floor only (DESIGN-SYSTEM-CONTRACT.md §9 rule 1). They were
 * written `min-h-12` unconditionally, so at a desk with a mouse every phone number and link stood 48 px tall:
 * a desk card was 164 px and a 1419 px window showed 2½ follow-ups (owner's screenshot, 2026-11-29).
 */
const touch = useTouchTargets();
</script>

<template>
  <div class="space-y-6">
    <section aria-labelledby="fu-who" class="space-y-2">
      <div class="flex flex-wrap items-center gap-2">
        <AppBadge :tone="stateBadge(line).tone">{{ stateBadge(line).text }}</AppBadge>
        <AppBadge v-if="SEVERITY_BADGE[line.severity]" :tone="SEVERITY_BADGE[line.severity]!.tone">{{ SEVERITY_BADGE[line.severity]!.text }}</AppBadge>
        <span class="text-xs text-ink-tertiary">{{ FOLLOW_UP_CATEGORY_LABELS[line.category] }} · {{ problemDetail(line) }}</span>
      </div>
      <h3 id="fu-who" class="text-sm font-semibold text-ink">{{ unitLabel(line) || line.subjectName }}</h3>
      <p v-if="line.driver" class="text-sm text-ink-secondary">{{ driverLabel(line) }}</p>
      <div v-if="line.driver?.phone" class="flex flex-wrap items-center gap-3">
        <a v-if="dial" :href="`tel:${dial}`" :class="{ 'min-h-12': touch }" class="inline-flex items-center text-sm font-medium text-link hover:text-link-hover" data-test="tel">{{ formatPhone(line.driver.phone) }}</a>
        <span v-else class="text-sm text-ink-secondary">{{ line.driver.phone }}</span>
        <AppButton size="sm" variant="secondary" @click="copyPhone">Copy</AppButton>
      </div>
      <p v-else-if="line.driver" class="text-xs text-ink-tertiary">No phone number on the driver's record.</p>
      <p v-else class="text-xs text-ink-tertiary">Nobody is on this unit in Samsara right now.</p>
      <nav v-if="linksOut.length" aria-label="Open the records" class="flex flex-wrap gap-x-4" data-test="links-out">
        <RouterLink v-for="l in linksOut" :key="l.to" :to="l.to" :class="{ 'min-h-12': touch }" class="inline-flex items-center text-sm font-medium text-link hover:text-link-hover">{{ l.label }}</RouterLink>
      </nav>
    </section>

    <!-- The call script (D-WD28): what to tell the driver and what to ask, read from the rule's catalogue. -->
    <section v-if="open && detail.script" aria-labelledby="fu-script" class="space-y-1" data-test="script">
      <h3 id="fu-script" class="text-sm font-semibold text-ink">On the call</h3>
      <p class="text-sm text-ink-secondary"><span class="font-medium text-ink">Say:</span> {{ detail.script.say }}</p>
      <p class="text-sm text-ink-secondary"><span class="font-medium text-ink">Ask:</span> {{ detail.script.ask }}</p>
    </section>
    <p v-if="open && detail.canAct" class="text-xs text-ink-tertiary">
      Closing here does not change Samsara: a safety event stays in Samsara's coaching list until it is coached there.
    </p>
    <p v-else-if="open" class="text-sm text-ink-muted">You can read this follow-up but not change it.</p>

    <FollowUpWarnings :follow-up-id="line.id" :warnings="detail.warnings" />

    <FollowUpTruckCodes v-if="followUpHasTruckCodes(line)" :follow-up-id="line.id" />

    <FollowUpCase :detail="detail" />

    <FollowUpBills :follow-up-id="line.id" :bills="detail.bills ?? []" />

    <section v-if="detail.history.length" aria-labelledby="fu-before" data-test="history-on-unit">
      <h3 id="fu-before" class="text-sm font-semibold text-ink">The same problem before</h3>
      <p class="mt-1 text-sm text-ink-muted">{{ historyLead }}</p>
      <ul class="mt-3 space-y-1">
        <li v-for="h in detail.history" :key="h.id" class="text-sm text-ink-secondary">
          {{ formatDisplayDate(h.closedAt) }} · {{ h.outcomeCode ? FOLLOW_UP_OUTCOME_CODE_LABELS[h.outcomeCode] : h.outcome === "not_a_problem" ? "Not a problem" : "Fixed" }}
          <span class="text-ink-tertiary"> · {{ h.warningCount }} warnings</span>
        </li>
      </ul>
    </section>

    <section aria-labelledby="fu-history">
      <h3 id="fu-history" class="text-sm font-semibold text-ink">History</h3>
      <p v-if="detail.actions.length" class="mt-1 text-sm text-ink-muted">Who did what, newest first.</p>
      <ul v-if="detail.actions.length" class="mt-3 space-y-2">
        <li v-for="a in detail.actions" :key="a.id" class="text-sm">
          <span class="font-medium text-ink">{{ FOLLOW_UP_ACTION_LABELS[a.action] }}</span>
          <span class="text-ink-tertiary"> · {{ a.actorName }} · {{ formatDisplayDateTime(a.at) }}</span>
          <p v-if="a.note" class="text-ink-secondary whitespace-pre-line">{{ a.note }}</p>
        </li>
      </ul>
      <p v-else class="mt-1 text-sm text-ink-muted">Nobody has acted on this yet. First warning {{ formatDisplayDateTime(line.firstAt) }}.</p>
    </section>
  </div>
</template>
