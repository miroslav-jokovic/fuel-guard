<script setup lang="ts">
import { computed, ref, toRef } from "vue";
import {
  AppButton as BaseButton,
  AppCard as BaseCard,
  AppDateField,
  AppFormField as FormField,
  AppInput as BaseInput,
  AppTextarea,
  FactList,
  type Fact,
} from "@silvicom/ui";
import { todayInZone, type OpsEvidenceField, type OpsPlaybookSettingsView } from "@silvicom/shared";
import SlideOver from "@/components/SlideOver.vue";
import StepUpPrompt from "@/components/StepUpPrompt.vue";
import { useStepUpRetry } from "@/composables/useStepUpRetry";
import { useToastStore } from "@/stores/toast";
import { formatDateTime } from "@/lib/format";
import { OPS_MODE_WORDS, playbookName, rateWords, refusalWords } from "./opsWords";
import { usePromoteOpsPlaybook, type OpsRefusal } from "./useOpsSettings";

/**
 * Promotion (D-ORC11, D-ORC32, D-ORC34): the evidence the API counts, each rate beside its Wilson lower bound,
 * every reason the next step is refused in plain words, and the one act that raises the mode.
 *
 * The page never decides whether a promotion may happen: `promotion.allowed` and `refusals` are the API's
 * verdict, and the API checks again on the request (and 0703 a third time). A promotion asks for:
 *  · a fresh sign-in — the API answers `step_up_required`, which the app's existing password prompt
 *    (`StepUpPrompt` + `useStepUpRetry`, in the drawer as `MemberRenameDrawer` has it) turns into "confirm your
 *    password", then re-sends the same promotion;
 *  · counsel's reference and date when `needsAttestation` (Q-ORC4: `act` of a check that messages drivers).
 */
const props = defineProps<{ view: OpsPlaybookSettingsView }>();
const key = toRef(() => props.view.playbook.key);
const promote = usePromoteOpsPlaybook(key);
const toast = useToastStore();
const { stepUpFor, holdForStepUp, confirmed, cancel } = useStepUpRetry();

const name = computed(() => playbookName(props.view.playbook.key));
const p = computed(() => props.view.promotion);
const ev = computed(() => props.view.evidence);
const unrecorded = (f: OpsEvidenceField) => ev.value.unrecorded.includes(f);
const counted = (f: OpsEvidenceField, value: string | number) => (unrecorded(f) ? "Not recorded yet" : value);
const days = (n: number) => `${n} calendar ${n === 1 ? "day" : "days"}`;

const facts = computed<Fact[]>(() => {
  const c = ev.value.counts;
  const out: Fact[] =
    p.value?.to === "act"
      ? [
          { key: "confirmed", label: "Confirmed or rejected", value: counted("confirmed", c.confirmed), numeric: true },
          { key: "unchanged", label: "Approved as prepared", value: counted("approvedUnchanged", rateWords(c.approvedUnchanged, c.confirmed, ev.value.lowerBound.approvedUnchanged)) },
          { key: "confirmedDays", label: "Span", value: counted("confirmedDays", days(c.confirmedDays)) },
        ]
      : [
          { key: "reviewed", label: "Decisions reviewed", value: counted("reviewed", c.reviewed), numeric: true },
          { key: "real", label: "Judged a real problem", value: counted("real", rateWords(c.real, c.reviewed, ev.value.lowerBound.real)) },
          { key: "reviewedDays", label: "Span", value: counted("reviewedDays", days(c.reviewedDays)) },
        ];
  out.push(
    { key: "harmful", label: "Harmful sends", value: counted("harmful", c.harmful), numeric: true, tone: c.harmful > 0 ? "text-danger-700" : undefined },
    { key: "unchecked", label: "Sends not checked for harm", value: counted("harmUnchecked", c.harmUnchecked), numeric: true, tone: c.harmUnchecked > 0 ? "text-caution-700" : undefined },
    { key: "expired", label: "Prepared, nobody decided", value: ev.value.expired, numeric: true },
  );
  return out;
});

const scope = computed(() => {
  const v = ev.value.versions;
  const versions = v.from === v.to ? `version ${v.to}` : `versions ${v.from} to ${v.to}`;
  return ev.value.since ? `Counted for ${versions}, since it entered this mode on ${formatDateTime(ev.value.since)}.` : `Counted for ${versions}.`;
});

const open = ref(false);
const note = ref("");
const reference = ref("");
const attestedOn = ref("");
const today = todayInZone(new Date(), Intl.DateTimeFormat().resolvedOptions().timeZone);
const attestationMissing = computed(() => Boolean(p.value?.needsAttestation) && (reference.value.trim().length < 3 || !attestedOn.value));

function close(): void {
  cancel();
  open.value = false;
}

async function send(): Promise<void> {
  const to = p.value?.to;
  if (!to) return;
  const input = {
    from: props.view.settings.mode,
    ...(note.value.trim() ? { note: note.value.trim() } : {}),
    ...(p.value?.needsAttestation ? { attestation: { reference: reference.value.trim(), date: attestedOn.value } } : {}),
  };
  try {
    await promote.mutateAsync(input);
    open.value = false;
    note.value = "";
    toast.success(`${name.value} is in ${OPS_MODE_WORDS[to].label}`);
  } catch (e) {
    if (holdForStepUp(e, send)) return;
    const r = e as OpsRefusal;
    toast.error("Could not promote this check", r.refusals?.length ? r.refusals.map(refusalWords).join(" ") : r.message);
  }
}
</script>

<template>
  <BaseCard as="section" aria-labelledby="ops-promotion-heading" data-test="ops-promotion">
    <h2 id="ops-promotion-heading" class="text-sm font-semibold text-ink">Promotion</h2>
    <template v-if="p">
      <p class="mt-1 text-sm text-ink-muted">
        Next step: {{ OPS_MODE_WORDS[p.to].label }}. {{ OPS_MODE_WORDS[p.to].means }}
      </p>
      <p v-if="p.to === 'watch'" class="mt-3 text-sm text-ink-secondary">Watch sends nothing, so it needs no evidence.</p>
      <template v-else>
        <div class="mt-4"><FactList :facts="facts" :columns="3" /></div>
        <p class="mt-2 text-xs text-ink-muted">{{ scope }} "At least" is the lowest the true rate is likely to be, given how many were counted.</p>
      </template>
      <div v-if="p.refusals.length" class="mt-4" data-test="ops-refusals">
        <h3 class="text-sm font-semibold text-ink">Not yet, because</h3>
        <ul class="mt-2 list-disc space-y-1 pl-5 text-sm text-ink-secondary">
          <li v-for="r in p.refusals" :key="r" :data-refusal="r">{{ refusalWords(r) }}</li>
        </ul>
      </div>
      <div class="mt-4">
        <BaseButton variant="primary" :disabled="!p.allowed || promote.isPending.value" data-test="ops-promote" @click="open = true">
          Promote to {{ OPS_MODE_WORDS[p.to].label }}
        </BaseButton>
      </div>
    </template>
    <p v-else class="mt-1 text-sm text-ink-muted">{{ name }} is at its highest step.</p>

    <SlideOver :open="open" :title="p ? `Promote ${name} to ${OPS_MODE_WORDS[p.to].label}` : 'Promote'" @close="close">
      <StepUpPrompt v-if="stepUpFor" :reason="stepUpFor" @confirmed="confirmed" @cancel="cancel" />
      <form v-else-if="p" id="ops-promote-form" class="space-y-6" @submit.prevent="send">
        <section aria-labelledby="ops-promote-what">
          <h3 id="ops-promote-what" class="text-sm font-semibold text-ink">What changes</h3>
          <p class="mt-1 text-sm text-ink-muted">{{ OPS_MODE_WORDS[p.to].means }} The evidence above is recorded with the promotion, and you will be asked for your password.</p>
        </section>
        <section v-if="p.needsAttestation" aria-labelledby="ops-promote-counsel">
          <h3 id="ops-promote-counsel" class="text-sm font-semibold text-ink">Counsel's review</h3>
          <p class="mt-1 text-sm text-ink-muted">This check messages drivers. Acting on its own needs counsel's review of those messages: give its reference and the date it was given.</p>
          <div class="mt-4 space-y-4">
            <FormField v-slot="field" label="Reference" required>
              <BaseInput v-bind="field" v-model="reference" maxlength="200" autocomplete="off" data-test="ops-attestation-reference" />
            </FormField>
            <FormField v-slot="field" label="Date of the review" required>
              <AppDateField v-bind="field" v-model="attestedOn" :max-date="today" data-test="ops-attestation-date" />
            </FormField>
          </div>
        </section>
        <FormField v-slot="field" label="Note" hint="Optional. Kept with the promotion.">
          <AppTextarea v-bind="field" v-model="note" :rows="3" maxlength="1000" />
        </FormField>
      </form>
      <template #footer>
        <BaseButton @click="close">Cancel</BaseButton>
        <BaseButton variant="primary" type="submit" form="ops-promote-form" :disabled="promote.isPending.value || attestationMissing || stepUpFor !== null" data-test="ops-promote-submit">
          {{ promote.isPending.value ? "Promoting…" : "Promote" }}
        </BaseButton>
      </template>
    </SlideOver>
  </BaseCard>
</template>
