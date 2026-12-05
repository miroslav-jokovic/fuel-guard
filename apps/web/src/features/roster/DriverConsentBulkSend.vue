<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AppButton, AppRadioGroup, BaseModal } from "@silvicom/ui";
import type { DriverConsentBulkResult, DriverConsentBulkScope, DriverConsentSkip } from "@silvicom/shared";
import { useConsentFormPlan, useSendConsentForms } from "@/composables/useDriverContactConsent";
import { useToastStore } from "@/stores/toast";

/**
 * "Send consent form" from the driver list (ORC-CN1b; D-ORC80, the owner: "send the link to ALL drivers to sign, like
 * the applicant signing"; ORC-CN1c, the owner's 12-05 gap: "select drivers, then send"). A dialog, not a page. It
 * emails a link to the drivers TICKED on the list — the list's own filters narrow first — or to every active driver
 * who has not signed, which stays one choice. Either way the dialog counts first: who gets one, who is skipped and
 * why, by name; it sends only on the press, and the API re-reads who on the send.
 *
 * The page opens it (`mode`) from the header ("every driver not signed") or from the selection bar ("the ticked
 * ones"), and decides who may: the API asks Dispatch.
 */
const props = defineProps<{
  /** Which choice it opens on; null is closed. */
  mode: "selected" | "unsigned" | null;
  /** The drivers ticked on the list. */
  selected: readonly string[];
}>();
const emit = defineEmits<{ close: [] }>();

const toast = useToastStore();
const choice = ref<"selected" | "unsigned">("unsigned");
const result = ref<DriverConsentBulkResult | null>(null);
watch(
  () => props.mode,
  (m) => {
    if (!m) return;
    choice.value = m === "selected" && props.selected.length > 0 ? "selected" : "unsigned";
    result.value = null;
  },
  { immediate: true },
);

const scope = computed<DriverConsentBulkScope | null>(() => {
  if (!props.mode) return null;
  return choice.value === "selected" && props.selected.length > 0 ? { scope: "selected", driverIds: [...props.selected] } : { scope: "unsigned" };
});
const plan = useConsentFormPlan(scope);
const send = useSendConsentForms();
const count = computed(() => plan.data.value?.toSend.length ?? 0);
const s = (n: number) => (n === 1 ? "" : "s");
const choices = computed(() => [
  { value: "selected", label: `The ${props.selected.length} driver${s(props.selected.length)} you selected` },
  { value: "unsigned", label: "Every active driver who has not signed" },
]);
const skipped = computed(() => result.value ?? plan.data.value);

async function confirm(): Promise<void> {
  if (!scope.value) return;
  try {
    result.value = await send.mutateAsync(scope.value);
    toast.success("Consent forms sent", `${result.value.sent} emailed`);
  } catch (e) {
    toast.error("Not sent", e instanceof Error ? e.message : undefined);
  }
}

const names = (xs: readonly DriverConsentSkip[]) => xs.map((x) => x.name).join(", ");
</script>

<template>
  <BaseModal :open="mode !== null" title="Send consent form" @close="emit('close')">
    <div class="space-y-3 text-sm text-ink-secondary" data-test="consent-bulk">
      <template v-if="result">
        <p data-test="consent-bulk-result">
          Emailed {{ result.sent }} driver{{ s(result.sent) }}.
          <span v-if="result.failed.length">Not sent to {{ result.failed.length }}: {{ names(result.failed) }}.</span>
        </p>
      </template>
      <template v-else>
        <AppRadioGroup v-if="selected.length > 0" v-model="choice" legend="Who gets it" :options="choices" data-test="consent-bulk-choice" />
        <p v-if="plan.isLoading.value">Counting drivers…</p>
        <p v-else-if="plan.isError.value">Could not count the drivers. Close this and try again.</p>
        <template v-else-if="plan.data.value">
          <p data-test="consent-bulk-count">
            <strong class="text-ink">{{ count }}</strong> driver{{ s(count) }} will get an email with their own link to
            sign how we may contact them — texts, automated calls, both or neither. Any link they hold now stops working.
          </p>
          <p v-if="plan.data.value.waiting || plan.data.value.signed">
            Not sent again: {{ plan.data.value.waiting }} already emailed a link that still works, and
            {{ plan.data.value.signed }} who signed. Use Send form on a driver's page to send one of them a new link.
          </p>
        </template>
      </template>
      <div v-if="skipped?.notActive.length" class="rounded-surface bg-surface-muted p-3" data-test="consent-bulk-not-active">
        <p class="font-medium text-ink">Not an active driver — not sent</p>
        <p>{{ names(skipped.notActive) }}</p>
      </div>
      <div v-if="skipped?.withoutEmail.length" class="rounded-surface bg-surface-muted p-3" data-test="consent-bulk-no-email">
        <p class="font-medium text-ink">No email on file — not sent</p>
        <p>{{ names(skipped.withoutEmail) }}</p>
      </div>
      <div v-if="skipped?.withoutPhone.length" class="rounded-surface bg-surface-muted p-3" data-test="consent-bulk-no-phone">
        <p class="font-medium text-ink">No mobile number on file — not sent</p>
        <p>{{ names(skipped.withoutPhone) }}</p>
      </div>
    </div>
    <template #footer>
      <AppButton variant="secondary" @click="emit('close')">{{ result ? "Close" : "Cancel" }}</AppButton>
      <AppButton v-if="!result" variant="primary" :disabled="count === 0 || plan.isFetching.value || send.isPending.value" data-test="consent-bulk-send" @click="confirm">
        {{ send.isPending.value ? "Sending…" : `Email ${count} driver${s(count)}` }}
      </AppButton>
    </template>
  </BaseModal>
</template>
