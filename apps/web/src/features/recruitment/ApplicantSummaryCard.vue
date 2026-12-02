<script setup lang="ts">
import { computed } from "vue";
import { AppButton as BaseButton, AppCallout, AppCard as BaseCard, FactList, type Fact } from "@silvicom/ui";
import { hiringStep, type Driver, type HiringChecklist, type HiringStep } from "@silvicom/shared";
import PhoneContact from "@/components/PhoneContact.vue";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { hiringPhaseBadge } from "@/lib/badges.recruiting";
import { formatDate } from "@/lib/format";

/**
 * Who this applicant is and what happens next, at the top of their page (Applicants redesign, owner
 * 2026-12-01: "build it … lets do not make this page completely out of flow").
 *
 * ── WHY IT IS BUILT FROM THE DETAIL PAGES' PIECES ─────────────────────────────────────────────
 * The vehicle, trailer and load pages open with a summary card: a heading, a status badge on its right,
 * and a `FactList` (D-US6). This is that card, for an applicant — the stage where the vehicle shows its
 * status, the phone and email a recruiter calls from, and the day they were invited — so the page reads
 * like the others rather than like a page of its own.
 *
 * The next step goes under it in an `AppCallout`, the product's one box for "this needs you", with the
 * button that opens that step's drawer: the same destination the checklist row opens (B6's rule, two
 * affordances and one place). It is the checklist's own `next`, read from the same fold, never
 * recomputed here. Warning tone only when the move is the office's; when the applicant or a lab owes
 * it, it says so in the info tone, because a box that is always amber stops being read (D-HUI4).
 */
const props = defineProps<{
  driver: Driver | null;
  checklist: HiringChecklist | null;
  /** When the live link was first sent, or the invitation made — the board's "invited" date. */
  invitedAt: string | null;
  /** The address the link goes to: the driver row's, else the live invitation's. */
  email: string | null;
}>();
const emit = defineEmits<{ open: [step: HiringStep] }>();

const next = computed<HiringStep | null>(
  () => props.checklist?.steps.find((s) => s.key === props.checklist?.next) ?? null,
);
/** The board's stage, from the same rule: the phase of the step the applicant is waiting on (`applicantBoard.ts`). */
const stage = computed(() => (props.checklist ? hiringPhaseBadge(next.value ? hiringStep(next.value.key).phase : null) : null));
const ours = computed(() => next.value?.state === "waiting_on_us");

const daysSince = (iso: string): number => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));

const facts = computed<Fact[]>(() => [
  { key: "phone", label: "Phone", value: props.driver?.phone ?? null },
  { key: "email", label: "Email", value: props.email },
  { key: "invited", label: "Invited", value: props.invitedAt ? formatDate(props.invitedAt) : null },
  {
    key: "days",
    label: "Days on the board",
    value: props.invitedAt ? daysSince(props.invitedAt) : null,
    numeric: true,
  },
]);
</script>

<template>
  <BaseCard data-test="applicant-summary">
    <div class="flex items-center justify-between gap-3">
      <h2 class="text-sm font-semibold text-ink">Applicant summary</h2>
      <span v-if="stage" :class="[BADGE_BASE, toneClass(stage.tone)]" data-test="applicant-stage">{{ stage.label }}</span>
    </div>
    <!-- Two a row: four put the email in a quarter of the card, where it broke mid-word (screenshots, 2026-12-02). -->
    <FactList class="mt-4" :facts="facts" :columns="2">
      <template #value-phone>
        <!-- The number never breaks; on a phone the call and text icons wrap under it instead of running into
             the email beside it in a ~170 px column (screenshots, 2026-12-02). -->
        <PhoneContact v-if="driver?.phone" class="flex-wrap whitespace-nowrap" :phone="driver.phone" :name="driver.full_name" />
        <span v-else class="text-ink-muted">—</span>
      </template>
      <template #value-email>
        <a v-if="email" :href="`mailto:${email}`" class="break-words text-link hover:text-link-hover [overflow-wrap:anywhere]">{{ email }}</a>
        <span v-else class="text-ink-muted">—</span>
      </template>
    </FactList>

    <AppCallout v-if="next" class="mt-4" :tone="ours ? 'warning' : 'info'" data-test="applicant-next">
      <span class="font-medium">{{ ours ? "Next — waiting on you:" : "Next — waiting on them:" }}</span>
      {{ hiringStep(next.key).action }}
      <template #actions>
        <BaseButton :variant="ours ? 'primary' : 'secondary'" size="sm" data-test="applicant-next-open" @click="emit('open', next)">
          {{ ours ? "Do it now" : "Open" }}
        </BaseButton>
      </template>
    </AppCallout>
    <p v-else-if="checklist" class="mt-4 text-sm text-ink-secondary" data-test="applicant-next">Nothing left to do on this application.</p>
  </BaseCard>
</template>
