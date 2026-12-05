<script setup lang="ts">
import { computed, ref } from "vue";
import { AppButton, BaseModal } from "@silvicom/ui";
import type { DriverConsentBulkResult, DriverConsentSkip } from "@silvicom/shared";
import { useConsentFormPlan, useSendConsentFormsToAll } from "@/composables/useDriverContactConsent";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";

/**
 * "Send consent forms" on the driver list (ORC-CN1b; D-ORC80, the owner: "send the link to ALL drivers to sign,
 * like the applicant signing"). A list action, not a page: it emails every active driver who has not signed and holds
 * no live emailed link. The dialog counts first — who gets one, who is skipped and why — and sends only on the press.
 * Drivers without an email or a mobile number are named, so the office can fix the roster or hand the link over.
 *
 * Shown to people who manage Dispatch: the API refuses anybody else, and the consent panel is Dispatch's.
 */
const session = useSessionStore();
const toast = useToastStore();
const open = ref(false);
const result = ref<DriverConsentBulkResult | null>(null);
const plan = useConsentFormPlan(open);
const send = useSendConsentFormsToAll();
const count = computed(() => plan.data.value?.toSend.length ?? 0);

function start(): void {
  result.value = null;
  open.value = true;
}

async function confirm(): Promise<void> {
  try {
    result.value = await send.mutateAsync();
    toast.success("Consent forms sent", `${result.value.sent} emailed`);
  } catch (e) {
    toast.error("Not sent", e instanceof Error ? e.message : undefined);
  }
}

const names = (xs: readonly DriverConsentSkip[]) => xs.map((x) => x.name).join(", ");
</script>

<template>
  <AppButton v-if="session.can('dispatch')" data-test="consent-bulk-open" @click="start">Send consent forms</AppButton>
  <BaseModal :open="open" title="Send consent forms" @close="open = false">
    <div class="space-y-3 text-sm text-ink-secondary" data-test="consent-bulk">
      <template v-if="result">
        <p data-test="consent-bulk-result">
          Emailed {{ result.sent }} driver{{ result.sent === 1 ? "" : "s" }}.
          <span v-if="result.failed.length">Not sent to {{ result.failed.length }}: {{ names(result.failed) }}.</span>
        </p>
      </template>
      <p v-else-if="plan.isLoading.value">Counting drivers…</p>
      <p v-else-if="plan.isError.value">Could not count the drivers. Close this and try again.</p>
      <template v-else-if="plan.data.value">
        <p data-test="consent-bulk-count">
          <strong class="text-ink">{{ count }}</strong> active driver{{ count === 1 ? "" : "s" }} will get an email with
          their own link to sign how we may contact them — texts, automated calls, both or neither. Any link they hold now
          stops working.
        </p>
        <p>
          Not sent again: {{ plan.data.value.waiting }} already emailed a link that still works, and
          {{ plan.data.value.signed }} who signed. Use Send form on a driver's page to send one of them a new link.
        </p>
      </template>
      <div v-if="(result ?? plan.data.value)?.withoutEmail.length" class="rounded-surface bg-surface-muted p-3" data-test="consent-bulk-no-email">
        <p class="font-medium text-ink">No email on file — not sent</p>
        <p>{{ names((result ?? plan.data.value)!.withoutEmail) }}</p>
      </div>
      <div v-if="(result ?? plan.data.value)?.withoutPhone.length" class="rounded-surface bg-surface-muted p-3" data-test="consent-bulk-no-phone">
        <p class="font-medium text-ink">No mobile number on file — not sent</p>
        <p>{{ names((result ?? plan.data.value)!.withoutPhone) }}</p>
      </div>
    </div>
    <template #footer>
      <AppButton variant="secondary" @click="open = false">{{ result ? "Close" : "Cancel" }}</AppButton>
      <AppButton v-if="!result" variant="primary" :disabled="count === 0 || send.isPending.value" data-test="consent-bulk-send" @click="confirm">
        {{ send.isPending.value ? "Sending…" : `Email ${count} driver${count === 1 ? "" : "s"}` }}
      </AppButton>
    </template>
  </BaseModal>
</template>
