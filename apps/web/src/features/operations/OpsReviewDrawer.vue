<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  AppButton as BaseButton,
  AppCallout,
  AppCheckbox,
  AppFormField as FormField,
  AppSegmentedControl,
  AppSelect,
  AppTextarea,
  FactList,
  type Fact,
} from "@silvicom/ui";
import { OPS_HARM_KINDS, OPS_REVIEW_VERDICTS, type OpsHarmKind, type OpsReviewItem, type OpsReviewVerdict } from "@silvicom/shared";
import SlideOver from "@/components/SlideOver.vue";
import { formatDateTime } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import { OPS_HARM_WORDS, OPS_VERDICT_WORDS, OPS_WHY_WORDS, decisionSent, decisionWords, factLines } from "./opsWords";
import { useRecordOpsReview } from "./useOpsReviews";

/**
 * One decision, read back and graded (D-ORC31, D-ORC33): what the check saw, what it did or would have done,
 * and the reviewer's verdict — real, not real, or can't tell — with a harm flag and its kind on a send, and a
 * note. A correction is a new review, so a decision already graded opens on the caller's newest verdict.
 *
 * Nobody grades an action they approved themselves (D-ORC31): `ownApproval` hides the form, and 0703 refuses it
 * too. A harmful verdict lowers the check to Shadow (`watch`) at once (the breaker); the page says so when it happens.
 */
const props = defineProps<{ playbook: string; item: OpsReviewItem | null }>();
const emit = defineEmits<{ close: []; saved: [item: OpsReviewItem] }>();
const record = useRecordOpsReview();
const toast = useToastStore();

const verdict = ref<OpsReviewVerdict | "">("");
const harmful = ref(false);
const harmKind = ref<OpsHarmKind | "">("");
const note = ref("");
watch(
  () => props.item,
  (i) => {
    verdict.value = i?.myVerdict ?? "";
    harmful.value = false;
    harmKind.value = "";
    note.value = "";
  },
  { immediate: true },
);

const verdictOptions = OPS_REVIEW_VERDICTS.map((v) => ({ value: v, label: OPS_VERDICT_WORDS[v] }));
const harmOptions = OPS_HARM_KINDS.map((k) => ({ value: k, label: OPS_HARM_WORDS[k] }));
const sent = computed(() => (props.item ? decisionSent(props.item) : false));
const ready = computed(() => verdict.value !== "" && (!harmful.value || harmKind.value !== ""));

const about = computed<Fact[]>(() => {
  const i = props.item;
  if (!i) return [];
  return [
    { key: "at", label: "When", value: formatDateTime(i.at) },
    { key: "why", label: "Why it is here", value: OPS_WHY_WORDS[i.why].label },
    { key: "reviewers", label: "Reviewed by", value: i.reviewers === 1 ? "1 person" : `${i.reviewers} people` },
  ];
});
const saw = computed<Fact[]>(() => (props.item?.facts != null ? factLines(props.item.facts).map((l, n) => ({ key: `f${n}`, ...l })) : []));

async function onSave(): Promise<void> {
  const i = props.item;
  if (!i || !ready.value) return;
  try {
    const out = await record.mutateAsync({
      playbook: props.playbook,
      runId: i.runId,
      runCreatedAt: i.runCreatedAt,
      stepKey: i.stepKey,
      attempt: i.attempt,
      verdict: verdict.value as OpsReviewVerdict,
      harmKind: harmful.value && harmKind.value ? harmKind.value : null,
      ...(note.value.trim() ? { note: note.value.trim() } : {}),
    });
    if (out.demoted) toast.warning("The check is back in Shadow", "A harmful send lowers it at once. Turning it on again is the owner's call, with a fresh sign-in.");
    else toast.success("Review recorded");
    emit("saved", i);
  } catch (e) {
    toast.error("Could not record the review", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <SlideOver :open="item !== null" title="Review a decision" :description="item ? decisionWords(item) : undefined" size="lg" @close="emit('close')">
    <div v-if="item" class="space-y-6">
      <FactList :facts="about" :columns="2" />
      <section aria-labelledby="ops-review-saw">
        <h3 id="ops-review-saw" class="text-sm font-semibold text-ink">What it saw</h3>
        <p v-if="item.factsOmittedBytes" class="mt-1 text-sm text-ink-muted">
          The facts were too large to keep ({{ Math.ceil(item.factsOmittedBytes / 1024) }} KB), so this decision cannot be read back.
        </p>
        <p v-else-if="!saw.length" class="mt-1 text-sm text-ink-muted">No facts were stored with this decision.</p>
        <div v-else class="mt-3" data-test="ops-review-facts"><FactList :facts="saw" layout="rows" /></div>
      </section>

      <AppCallout v-if="item.ownApproval" tone="info" data-test="ops-review-own">
        You approved this action yourself, so someone else grades it.
      </AppCallout>
      <form v-else id="ops-review-form" class="space-y-4" @submit.prevent="onSave">
        <div>
          <p class="text-sm font-medium text-ink-secondary">Was the problem real?</p>
          <AppSegmentedControl
            class="mt-1"
            :model-value="verdict"
            :options="verdictOptions"
            label="Was the problem real?"
            data-test="ops-review-verdict"
            @update:model-value="verdict = $event as OpsReviewVerdict"
          />
        </div>
        <template v-if="sent">
          <AppCheckbox v-model="harmful" label="This send did harm" data-test="ops-review-harmful" />
          <FormField v-if="harmful" v-slot="field" label="What harm" hint="A harmful send puts the check back in Shadow at once.">
            <AppSelect
              v-bind="field"
              :model-value="harmKind"
              :options="harmOptions"
              placeholder="Choose what went wrong"
              data-test="ops-review-harm-kind"
              @update:model-value="harmKind = String($event) as OpsHarmKind"
            />
          </FormField>
        </template>
        <FormField v-slot="field" label="Note" hint="Optional.">
          <AppTextarea v-bind="field" v-model="note" :rows="3" maxlength="500" data-test="ops-review-note" />
        </FormField>
      </form>
    </div>
    <template #footer>
      <BaseButton @click="emit('close')">Close</BaseButton>
      <BaseButton
        v-if="item && !item.ownApproval"
        variant="primary"
        type="submit"
        form="ops-review-form"
        :disabled="!ready || record.isPending.value"
        data-test="ops-review-save"
      >
        {{ record.isPending.value ? "Saving…" : item.myVerdict ? "Save correction" : "Save review" }}
      </BaseButton>
    </template>
  </SlideOver>
</template>
