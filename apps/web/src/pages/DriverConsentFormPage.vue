<!-- ui-adoption: not-a-record — the token is a public link, not a record id, as on ApplyPage: a dead link answers in
     one sentence by design, and the driver has no list to go back to. -->
<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute } from "vue-router";
import { AppButton, AppCallout, AppCard, AppCheckbox, AppFormField, AppInput } from "@silvicom/ui";
import { formatDisplayDateTime } from "@silvicom/shared";
import { useDriverConsentForm, useSignDriverConsent } from "@/composables/useDriverConsentForm";

/**
 * The driver's signed consent form (ORC-CN1, D-ORC56, D-ORC80, D-ORC81). One page, on the driver's phone: the full
 * terms, then two separate boxes — texts, and automated calls — both UNTICKED, a typed name, and Sign. Each ticked box
 * becomes its own grant with the exact words shown here (D-ORC72e). Ticking neither is not a signature: the driver
 * closes the page, and nothing is recorded.
 *
 * The words come from the API, built for this carrier and this link's number, so what is shown is what is stored.
 */
const route = useRoute();
const token = computed(() => String(route.params.token ?? ""));
const form = useDriverConsentForm(token);
const signing = useSignDriverConsent(token);
const v = computed(() => form.data.value);

const texts = ref(false);
const calls = ref(false);
const name = ref("");
const canSign = computed(() => (texts.value || calls.value) && name.value.trim().length >= 2 && !signing.isPending.value);

function submit(): void {
  if (!canSign.value) return;
  signing.mutate({ texts: texts.value, calls: calls.value, signedName: name.value.trim() });
}

const agreedLine = computed(() => {
  const a = v.value?.agreed;
  if (!a) return "";
  if (a.texts && a.calls) return "You agreed to texts and to automated calls.";
  return a.texts ? "You agreed to texts. You did not agree to automated calls." : "You agreed to automated calls. You did not agree to texts.";
});
</script>

<template>
  <div class="space-y-4">
    <div v-if="form.isPending.value" class="text-sm text-ink-muted">Opening…</div>

    <AppCard v-else-if="form.isError.value || !v">
      <h1 class="text-lg font-semibold text-ink">Texts and calls from your carrier</h1>
      <p class="mt-2 text-sm text-ink-muted" data-testid="dead-link">{{ form.error.value?.message }}</p>
    </AppCard>

    <AppCard v-else-if="v.signedAt" data-testid="signed">
      <h1 class="text-lg font-semibold text-ink">Thank you{{ v.firstName ? `, ${v.firstName}` : "" }}</h1>
      <p class="mt-2 text-sm text-ink-secondary">{{ agreedLine }}</p>
      <p class="mt-1 text-sm text-ink-muted">Signed {{ formatDisplayDateTime(v.signedAt) }}.</p>
      <p class="mt-4 text-sm text-ink-secondary">
        To stop texts, reply STOP to any text. To stop calls, say "stop calling" on any call, or tell the office.
      </p>
    </AppCard>

    <AppCard v-else>
      <h1 class="text-lg font-semibold text-ink">May {{ v.carrier || "your carrier" }} text and call you?</h1>
      <p class="mt-2 text-sm text-ink-secondary">
        {{ v.firstName ? `${v.firstName}, this` : "This" }} is about your phone number ending {{ v.phoneLast4 }}. Tick
        only what you want. {{ v.words.terms }}
      </p>

      <form class="mt-4 space-y-4" data-testid="consent-form" @submit.prevent="submit">
        <div class="rounded-surface border border-edge p-3">
          <AppCheckbox v-model="texts" label="Yes, text me" data-testid="box-texts" />
          <p class="mt-2 text-sm text-ink-secondary" data-testid="words-texts">{{ v.words.texts }}</p>
        </div>
        <div class="rounded-surface border border-edge p-3">
          <AppCheckbox v-model="calls" label="Yes, call me with an automated assistant" data-testid="box-calls" />
          <p class="mt-2 text-sm text-ink-secondary" data-testid="words-calls">{{ v.words.calls }}</p>
        </div>

        <AppFormField v-slot="field" label="Type your full name to sign" required>
          <AppInput v-bind="field" v-model="name" autocomplete="name" data-testid="signed-name" />
        </AppFormField>

        <AppCallout v-if="signing.isError.value" tone="danger">{{ signing.error.value?.message }}</AppCallout>
        <p v-if="!texts && !calls" class="text-xs text-ink-muted">If you do not want either, close this page. Nothing is recorded.</p>

        <AppButton type="submit" variant="primary" class="w-full" :disabled="!canSign" data-testid="sign">
          {{ signing.isPending.value ? "Signing…" : "Sign" }}
        </AppButton>
      </form>
    </AppCard>
  </div>
</template>
