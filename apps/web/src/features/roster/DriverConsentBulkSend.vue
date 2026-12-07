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
 * why, by name — an email lane Orange's rule says is cut off among them (ORC-CN1d), each linked to the driver's page
 * where it is fixed; it sends only on the press, and the API re-reads who on the send.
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
  <BaseModal :open="mode !== null" title="Send consent form" description="Each driver gets their own link by email." @close="emit('close')">
    <!-- DESIGN-SYSTEM-CONTRACT §6.2: body root space-y-6, one labelled section per part (ORC-CN1d brought the
         CN1b/CN1c dialog to it: its skip lists were tinted cards inside the dialog, with unlabelled headings). -->
    <div class="space-y-6 text-sm text-ink-secondary" data-test="consent-bulk">
      <p v-if="result" data-test="consent-bulk-result">
        Emailed {{ result.sent }} driver{{ s(result.sent) }}.
        <span v-if="result.failed.length">Not sent to {{ result.failed.length }}: {{ names(result.failed) }}.</span>
      </p>
      <template v-else>
        <AppRadioGroup v-if="selected.length > 0" v-model="choice" legend="Who gets it" :options="choices" data-test="consent-bulk-choice" />
        <p v-if="plan.isLoading.value">Counting drivers…</p>
        <p v-else-if="plan.isError.value">Could not count the drivers. Close this and try again.</p>
        <section v-else-if="plan.data.value" aria-labelledby="consent-bulk-count-h" data-test="consent-bulk-count">
          <h3 id="consent-bulk-count-h" class="text-sm font-semibold text-ink">{{ count }} driver{{ s(count) }} will get an email</h3>
          <p class="mt-1">
            Each opens their own link to sign how we may contact them — texts, automated calls, both or neither. Any link
            they hold now stops working.
          </p>
          <p v-if="plan.data.value.waiting || plan.data.value.signed" class="mt-2">
            Not sent again: {{ plan.data.value.waiting }} already emailed a link that still works, and
            {{ plan.data.value.signed }} who signed. Use Send form on a driver's page to send one of them a new link.
          </p>
          <!-- D-ORC121: company drivers the owner recorded, and yeses taken by phone, are not asked to sign. -->
          <p v-if="plan.data.value.agreed" class="mt-2" data-test="consent-bulk-agreed">
            Not sent: {{ plan.data.value.agreed }} who already agreed — company drivers recorded by the owner, or a yes taken by phone.
          </p>
        </section>
      </template>
      <!-- ORC-CN1d: lane Orange's rule. Each name opens the driver's page, where the email is fixed. -->
      <section v-if="skipped?.emailCutOff.length" aria-labelledby="consent-bulk-cut-off-h" data-test="consent-bulk-cut-off">
        <h3 id="consent-bulk-cut-off-h" class="text-sm font-semibold text-ink">Email looks cut off — fix it on the driver's page</h3>
        <ul class="mt-1 space-y-1">
          <li v-for="d in skipped.emailCutOff" :key="d.driverId">
            <RouterLink :to="{ name: 'driver-detail', params: { id: d.driverId } }" class="font-medium text-ink underline underline-offset-2">{{ d.name }}</RouterLink>
            — {{ d.reason }}
          </li>
        </ul>
      </section>
      <section v-if="skipped?.withoutEmail.length" aria-labelledby="consent-bulk-no-email-h" data-test="consent-bulk-no-email">
        <h3 id="consent-bulk-no-email-h" class="text-sm font-semibold text-ink">No email on file — not sent</h3>
        <p class="mt-1">{{ names(skipped.withoutEmail) }}</p>
      </section>
      <section v-if="skipped?.withoutPhone.length" aria-labelledby="consent-bulk-no-phone-h" data-test="consent-bulk-no-phone">
        <h3 id="consent-bulk-no-phone-h" class="text-sm font-semibold text-ink">No mobile number on file — not sent</h3>
        <p class="mt-1">{{ names(skipped.withoutPhone) }}</p>
      </section>
      <section v-if="skipped?.notActive.length" aria-labelledby="consent-bulk-not-active-h" data-test="consent-bulk-not-active">
        <h3 id="consent-bulk-not-active-h" class="text-sm font-semibold text-ink">Not an active driver — not sent</h3>
        <p class="mt-1">{{ names(skipped.notActive) }}</p>
      </section>
    </div>
    <template #footer>
      <AppButton variant="secondary" @click="emit('close')">{{ result ? "Close" : "Cancel" }}</AppButton>
      <AppButton v-if="!result" variant="primary" :disabled="count === 0 || plan.isFetching.value || send.isPending.value" data-test="consent-bulk-send" @click="confirm">
        {{ send.isPending.value ? "Sending…" : `Email ${count} driver${s(count)}` }}
      </AppButton>
    </template>
  </BaseModal>
</template>
