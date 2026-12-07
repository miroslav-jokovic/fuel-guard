<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AppButton, AppCheckbox, BaseModal } from "@silvicom/ui";
import type { AttestationSkip, DriverAttestationResult } from "@silvicom/shared";
import { useAttestationPlan, useRecordAttestation } from "@/composables/useDriverContactConsent";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";

/**
 * "Record existing consent" on the Drivers list (OPERATIONS-ORCHESTRATOR-PLAN D-ORC121; owner 2026-12-07: "we have
 * oral consent from all drivers already"; "only drivers that are driving for owner operators are 1099, so we can send
 * the consent forms to them"). The owner's one act: it records, for every active company driver, the consent they
 * already gave by giving their number for work — texts and calls, one record each — in the owner's words, shown here
 * word for word.
 *
 * Its own button and dialog, shown to the admin only (the API's `drivers.consent-attestation` is admin-only by name),
 * so the Drivers page carries one line for it. The dialog names every driver before anything is written: who is
 * recorded, who drives for an owner-operator (they get the signed form instead), who has no number, who said no. A
 * driver whose type is wrong on the roster is seen here and fixed on their page first. The record carries exactly the
 * ids on screen, and the owner's tick.
 */
const session = useSessionStore();
const toast = useToastStore();
const open = ref(false);
const confirmed = ref(false);
const result = ref<DriverAttestationResult | null>(null);
watch(open, (o) => {
  if (!o) return;
  confirmed.value = false;
  result.value = null;
});

const plan = useAttestationPlan(open);
const record = useRecordAttestation();
const count = computed(() => plan.data.value?.toRecord.length ?? 0);
const s = (n: number) => (n === 1 ? "" : "s");
const names = (xs: readonly AttestationSkip[]) => xs.map((x) => x.name).join(", ");

async function confirm(): Promise<void> {
  const p = plan.data.value;
  if (!p || !confirmed.value) return;
  try {
    result.value = await record.mutateAsync({ driverIds: p.toRecord.map((d) => d.driverId), wordsVersion: p.wordsVersion, confirmed: true });
    toast.success("Consent recorded", `${result.value.recorded.length} company driver${s(result.value.recorded.length)}`);
  } catch (e) {
    toast.error("Not recorded", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <AppButton v-if="session.admin" variant="secondary" data-test="attest-open" @click="open = true">Record existing consent</AppButton>
  <BaseModal :open="open" title="Record company drivers' existing consent" description="For drivers who already agreed to work texts and calls as part of their job." @close="open = false">
    <!-- DESIGN-SYSTEM-CONTRACT §6.2: body root space-y-6, one labelled section per part — as DriverConsentBulkSend. -->
    <div class="space-y-6 text-sm text-ink-secondary" data-test="attest">
      <p v-if="result" data-test="attest-result">
        Recorded {{ result.recorded.length }} company driver{{ s(result.recorded.length) }}. They can now be texted and called about their work.
        <span v-if="result.notRecorded.length">Not recorded: {{ names(result.notRecorded) }} — open the dialog again to see why.</span>
      </p>
      <template v-else>
        <p v-if="plan.isLoading.value">Counting drivers…</p>
        <p v-else-if="plan.isError.value">Could not count the drivers. Close this and try again.</p>
        <template v-else-if="plan.data.value">
          <section aria-labelledby="attest-count-h" data-test="attest-count">
            <h3 id="attest-count-h" class="text-sm font-semibold text-ink">{{ count }} company driver{{ s(count) }} will be recorded</h3>
            <p class="mt-1">{{ names(plan.data.value.toRecord) || "Nobody is left to record." }}</p>
            <p v-if="plan.data.value.alreadyAgreed" class="mt-2">Already agreed, not recorded again: {{ plan.data.value.alreadyAgreed }}.</p>
          </section>
          <section aria-labelledby="attest-words-h" data-test="attest-words">
            <h3 id="attest-words-h" class="text-sm font-semibold text-ink">What you confirm, for each of them</h3>
            <blockquote class="mt-1 border-l-2 border-edge pl-3 text-ink">{{ plan.data.value.words }}</blockquote>
          </section>
          <section v-if="plan.data.value.ownerOperators.length" aria-labelledby="attest-oo-h" data-test="attest-owner-operators">
            <h3 id="attest-oo-h" class="text-sm font-semibold text-ink">Drive for an owner-operator — not included</h3>
            <p class="mt-1">
              {{ names(plan.data.value.ownerOperators) }}. They are not your employees, so send them the consent form. If one of them is a
              company driver, change their type on their page first.
            </p>
          </section>
          <section v-if="plan.data.value.withoutPhone.length" aria-labelledby="attest-no-phone-h" data-test="attest-no-phone">
            <h3 id="attest-no-phone-h" class="text-sm font-semibold text-ink">No mobile number on file — not included</h3>
            <p class="mt-1">{{ names(plan.data.value.withoutPhone) }}</p>
          </section>
          <section v-if="plan.data.value.declined.length" aria-labelledby="attest-declined-h" data-test="attest-declined">
            <h3 id="attest-declined-h" class="text-sm font-semibold text-ink">Asked us to stop — not included</h3>
            <p class="mt-1">{{ names(plan.data.value.declined) }}. Their own word stands; only they can take it back.</p>
          </section>
          <AppCheckbox v-if="count > 0" v-model="confirmed" label="I confirm this is true for every company driver named above." data-test="attest-confirm" />
        </template>
      </template>
    </div>
    <template #footer>
      <AppButton variant="secondary" @click="open = false">{{ result ? "Close" : "Cancel" }}</AppButton>
      <AppButton v-if="!result" variant="primary" :disabled="count === 0 || !confirmed || plan.isFetching.value || record.isPending.value" data-test="attest-record" @click="confirm">
        {{ record.isPending.value ? "Recording…" : `Record ${count} driver${s(count)}` }}
      </AppButton>
    </template>
  </BaseModal>
</template>
