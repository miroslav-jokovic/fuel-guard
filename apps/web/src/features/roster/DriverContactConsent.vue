<script setup lang="ts">
import { computed, ref } from "vue";
import { AppBadge, AppButton, AppCallout, AppCheckbox, AppInput } from "@silvicom/ui";
import { DRIVER_CONSENT_FORM_STATUS_LABELS, driverEmailCutOff, type ContactChannelView, type DriverContactConsentView, type DriverDetail } from "@silvicom/shared";
import { useDriverContactConsent, useMakeConsentLink, useRecordOfficeStop, useRecordVerbalConsent, useSendConsentForm } from "@/composables/useDriverContactConsent";
import { useConsentAccess } from "@/composables/useConsentAccess";
import { useToastStore } from "@/stores/toast";
import { formatDateTime } from "@/lib/format";
import EmailText from "./EmailText.vue";

/**
 * "Record verbal consent" (ORC-CN0, Q-ORC45 answered (a) by the owner 2026-12-04). The office reads the filed
 * script to the driver, then the calls question, and ticks what the driver said yes to. Texts and calls are two
 * answers (D-ORC72e, D-ORC81), each recorded as its own grant with the words read and who recorded it.
 *
 * Shown to people who can see Dispatch or Safety (the API refuses anybody else); the buttons to people who manage either.
 * In the driver page's contact section, beside the phone the consent is for — no new page (D-ORC57).
 */
const props = defineProps<{ driver: DriverDetail }>();

const toast = useToastStore();
// ORC-CN4: Dispatch OR Safety (`useConsentAccess`), the API's own list.
const { canView, canManage } = useConsentAccess();
const consent = useDriverContactConsent(computed(() => props.driver.id), canView);
const record = useRecordVerbalConsent();
const makeLink = useMakeConsentLink();
const link = ref<{ url: string; expiresAt: string } | null>(null);

/**
 * ORC-CN1: the signed form's link, for the office to hand over — copied into an email, read out, shown on a screen.
 * Not texted: a driver without a texts yes may not be texted, and asking for one by text is the message it permits.
 */
async function getLink(): Promise<void> {
  try {
    link.value = await makeLink.mutateAsync(props.driver.id);
  } catch (e) {
    toast.error("No link made", e instanceof Error ? e.message : undefined);
  }
}

/**
 * ORC-CN1b (D-ORC80): Send form emails the driver a new link — the one they hold stops working. Email only: a driver
 * without a texts yes may not be texted. With no email on file the button is off and says why.
 */
const sendForm = useSendConsentForm();
const form = computed(() => view.value?.form ?? null);
/**
 * The address Send form emails, and why it would not (ORC-CN1e): the driver page's OWN driver row — the one the
 * Contact card shows and Edit corrects — read through lane Orange's one rule (`driverEmailCutOff`). Not the consent
 * API's copy: an Edit refreshes this row at once, and the panel and the card can never disagree.
 */
const email = computed(() => props.driver.email?.trim() || null);
const emailCutOff = computed(() => driverEmailCutOff(email.value, props.driver.email_source));
async function emailForm(): Promise<void> {
  try {
    const f = await sendForm.mutateAsync(props.driver.id);
    link.value = null;
    toast.success("Form sent", f.sentTo ? `Emailed to ${f.sentTo}` : undefined);
  } catch (e) {
    toast.error("Form not sent", e instanceof Error ? e.message : undefined);
  }
}
const formLine = computed(() => {
  const f = form.value;
  if (!f) return null;
  const at = f.signedAt ?? f.openedAt ?? f.sentAt;
  return `${DRIVER_CONSENT_FORM_STATUS_LABELS[f.status]}${at && f.status !== "expired" ? ` · ${formatDateTime(at)}` : ""}${f.sentTo && f.status === "sent" ? ` · to ${f.sentTo}` : ""}`;
});

async function copyLink(): Promise<void> {
  if (!link.value) return;
  await navigator.clipboard.writeText(link.value.url);
  toast.success("Link copied");
}

/**
 * The answer, only when it is the shape the API promises. A page test that stubs every request with one body
 * (`fuelSectionGate.test.ts` mounts the driver page) must not crash this row; a malformed answer reads as
 * "could not read", never as a guess.
 */
const view = computed<DriverContactConsentView | null>(() => {
  const v = consent.data.value as Partial<DriverContactConsentView> | null | undefined;
  return v && v.texts?.state && v.calls?.state && v.script?.texts && v.script?.calls ? (v as DriverContactConsentView) : null;
});

const open = ref(false);

/**
 * "They asked us to stop" (B4; D-ORC73): the driver told a person. Open to everybody who sees this row, not only
 * Dispatch managers — honouring a stop can never harm the driver. A texts stop stops the number on the line too.
 */
const stopping = ref(false);
const stopTexts = ref(false);
const stopCalls = ref(false);
const said = ref("");
const officeStop = useRecordOfficeStop();
function startStop(): void {
  stopTexts.value = false;
  stopCalls.value = false;
  said.value = "";
  stopping.value = true;
}
async function saveStop(): Promise<void> {
  try {
    await officeStop.mutateAsync({ driverId: props.driver.id, input: { texts: stopTexts.value, calls: stopCalls.value, said: said.value } });
    toast.success("Recorded", "We will not contact them that way again until they say so themselves.");
    stopping.value = false;
  } catch (e) {
    toast.error("Not recorded", e instanceof Error ? e.message : undefined);
  }
}
const texts = ref(false);
const calls = ref(false);


const LABEL: Record<ContactChannelView["state"], { text: string; tone: "success" | "danger" | "neutral" }> = {
  granted: { text: "Agreed", tone: "success" },
  revoked: { text: "Said stop", tone: "danger" },
  none: { text: "Not asked", tone: "neutral" },
};
const describe = (v: ContactChannelView) => (v.at ? `${LABEL[v.state].text} · ${formatDateTime(v.at)}` : LABEL[v.state].text);

function start(): void {
  texts.value = false;
  calls.value = false;
  open.value = true;
}

async function save(): Promise<void> {
  try {
    // The versions of the words on screen go back with the answer: the API refuses them if the script moved since.
    const versions = { texts: view.value?.script.texts.version, calls: view.value?.script.calls.version };
    await record.mutateAsync({ driverId: props.driver.id, input: { texts: texts.value, calls: calls.value, versions } });
    toast.success("Consent recorded", [texts.value && "texts", calls.value && "calls"].filter(Boolean).join(" and "));
    open.value = false;
  } catch (e) {
    toast.error("Not recorded", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <div v-if="canView" class="border-t border-edge-subtle pt-4" data-test="contact-consent">
    <!-- Stacked on a phone, side by side from sm (CN1d: at 390 px the words had a third of the width beside a ragged
         column of four buttons). -->
    <div class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <div>
        <p class="text-sm font-medium text-ink">Texts and automated calls</p>
        <p v-if="view" class="mt-1 flex flex-wrap gap-2 text-xs text-ink-tertiary">
          <span>Texts: <AppBadge :tone="LABEL[view.texts.state].tone">{{ describe(view.texts) }}</AppBadge></span>
          <span>Calls: <AppBadge :tone="LABEL[view.calls.state].tone">{{ describe(view.calls) }}</AppBadge></span>
        </p>
        <p v-else-if="consent.isError.value || consent.data.value" class="mt-1 text-xs text-ink-tertiary">Could not read the consent.</p>
        <p v-if="formLine" class="mt-1 text-xs text-ink-tertiary" data-test="consent-form-status">Signed form: {{ formLine }}</p>
        <p v-if="form && form.status !== 'signed' && email && !emailCutOff" class="mt-1 text-xs text-ink-tertiary" data-test="consent-form-to">
          Send form emails <EmailText :email="email" />
        </p>
        <!-- ORC-CN1d: lane Orange's rule — an address that would bounce is not mailed, and the panel says why first,
             in the Contact card's words. -->
        <p v-if="form && emailCutOff && form.status !== 'signed'" class="mt-1 text-xs text-warning-700" data-test="consent-email-cut-off">
          Not emailed to <EmailText :email="email" />: {{ emailCutOff }} Fix it with Edit on the Contact card.
        </p>
      </div>
      <!-- One row at a desk (CN1e design check, 1440 px: a long cut-off sentence on the left pushed the four actions
           into two ragged rows); the words wrap instead. Between sm and lg the actions may still wrap. -->
      <div v-if="!open && !stopping" class="flex flex-wrap gap-2 sm:justify-end lg:shrink-0 lg:flex-nowrap">
        <AppButton
          v-if="canManage && form?.status !== 'signed'"
          variant="secondary"
          :disabled="sendForm.isPending.value || !view?.phone || !email || !!emailCutOff"
          :title="!email ? 'No email on file — add it with Edit, or use Get form link' : (emailCutOff ?? undefined)"
          data-test="send-consent-form"
          @click="emailForm"
        >{{ form && form.status !== "not_sent" && form.status !== "made" ? "Send form again" : "Send form" }}</AppButton>
        <AppButton v-if="canManage" variant="secondary" :disabled="makeLink.isPending.value || !view?.phone" data-test="make-consent-link" @click="getLink">Get form link</AppButton>
        <AppButton v-if="canManage" variant="secondary" :disabled="!view" data-test="record-consent" @click="start">Record verbal consent</AppButton>
        <AppButton variant="ghost" :disabled="!view?.phone" data-test="office-stop" @click="startStop">They asked us to stop</AppButton>
      </div>
    </div>

    <div v-if="link" class="mt-3 space-y-2" data-test="consent-link">
      <p class="text-xs text-ink-secondary">
        Give the driver this link — email it, or show it to them. Do not text it unless they already agreed to texts.
        It works for 30 days, until {{ formatDateTime(link.expiresAt) }}; a new link replaces it.
      </p>
      <div class="flex gap-2">
        <p class="min-w-0 flex-1 truncate rounded-surface bg-surface-muted p-2 text-sm text-ink" data-test="consent-link-url">{{ link.url }}</p>
        <AppButton variant="secondary" @click="copyLink">Copy</AppButton>
      </div>
    </div>

    <div v-if="stopping" class="mt-3 space-y-3" data-test="stop-panel">
      <p class="text-sm text-ink">What did they ask us to stop, at {{ view?.phone }}?</p>
      <AppCheckbox v-model="stopTexts" label="Texts" data-test="stop-texts" />
      <AppCheckbox v-model="stopCalls" label="Automated calls" data-test="stop-calls" />
      <AppInput v-model="said" placeholder="What they said (optional)" aria-label="What they said" />
      <p class="text-xs text-ink-tertiary">Only they can undo a texts stop, by texting START to our number.</p>
      <div class="flex justify-end gap-2">
        <AppButton variant="ghost" @click="stopping = false">Cancel</AppButton>
        <AppButton variant="primary" :disabled="(!stopTexts && !stopCalls) || officeStop.isPending.value" data-test="stop-save" @click="saveStop">Record</AppButton>
      </div>
    </div>

    <div v-if="open" class="mt-3 space-y-3" data-test="consent-panel">
      <AppCallout v-if="view?.lineStopped" tone="warning">
        This number replied STOP. Only their own START lifts it — ask them to text START to our number. You can still record calls.
      </AppCallout>
      <AppCallout v-if="view && !view.phone" tone="warning">
        No mobile number on file. Add it from the roster first.
      </AppCallout>
      <p v-if="view?.phone" class="text-xs text-ink-secondary" data-test="consent-phone">This is consent for {{ view.phone }}.</p>
      <p class="text-xs font-medium text-ink-secondary">1. Read this, word for word:</p>
      <p class="rounded-surface bg-surface-muted p-3 text-sm text-ink" data-test="consent-script">{{ view?.script.texts.read }}</p>
      <AppCheckbox v-model="texts" :disabled="view?.lineStopped" label="They said yes to texts" data-test="consent-texts" />
      <p class="text-xs font-medium text-ink-secondary">2. Then ask:</p>
      <p class="rounded-surface bg-surface-muted p-3 text-sm text-ink" data-test="consent-calls-question">{{ view?.script.calls.read }}</p>
      <AppCheckbox v-model="calls" label="They said yes to calls" data-test="consent-calls" />
      <p class="text-xs text-ink-tertiary">
        By recording, you confirm: <span v-if="texts">“{{ view?.script.texts.confirm }}”</span>
        <span v-if="calls"> “{{ view?.script.calls.confirm }}”</span>
        <span v-if="!texts && !calls">tick what they said yes to. If they said no, record nothing.</span>
      </p>
      <div class="flex justify-end gap-2">
        <AppButton variant="ghost" @click="open = false">Cancel</AppButton>
        <AppButton variant="primary" :disabled="(!texts && !calls) || record.isPending.value || !view?.phone" data-test="consent-save" @click="save">
          {{ record.isPending.value ? "Recording…" : "Record" }}
        </AppButton>
      </div>
    </div>
  </div>
</template>
