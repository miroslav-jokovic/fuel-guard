<script setup lang="ts">
import { computed, toRef } from "vue";
import { AppButton as BaseButton, AppCard as BaseCard } from "@silvicom/ui";
import DocumentCaptureFields from "@/features/apply/DocumentCaptureFields.vue";
import ApplicationFiledCard from "@/features/apply/ApplicationFiledCard.vue";
import AskAgainScreen from "@/features/apply/AskAgainScreen.vue";
import { askAgainIssue, type useAskAgain } from "@/features/apply/askAgain";
import DraftUnlockGate from "@/features/apply/DraftUnlockGate.vue";
import EsignConsentGate from "@/features/apply/EsignConsentGate.vue";
import PartOneClearinghouse from "@/features/apply/partOne/PartOneClearinghouse.vue";
import PartOneFlow from "@/features/apply/partOne/PartOneFlow.vue";
import type { PartOneInputs } from "@/features/apply/partOne/usePartOne";
import ApplyWaitScreen from "@/features/apply/ApplyWaitScreen.vue";
import SigningCeremony from "@/features/apply/signing/SigningCeremony.vue";
import SignOffScreen from "@/features/apply/SignOffScreen.vue";
import ApplyExpectations from "@/features/apply/ApplyExpectations.vue";
import ApplyScreenMark from "@/features/apply/ApplyScreenMark.vue";
import { provideScreenEvents } from "@/features/apply/useScreenEvents";
import { useLinkMemo } from "@/features/apply/linkMemo";
import type { ApplicationDraft } from "@/features/apply/draft";
import type { SectionIssue } from "@/features/apply/useApplicationWizard";
import type {
  ApplyEsignConsent,
  ApplyPacketStop,
  ApplyRelease,
  useApplyInvitationQuery,
  Released,
} from "@/features/apply/useApplication";
import { APPLY_COPY } from "@/features/apply/strings";

/**
 * Which screen an application link is on — the phase chain `ApplyPage.vue` used to hold inline.
 *
 * ⚠ **Split out of `ApplyPage.vue` on 2026-09-26 (APPLICATION-FLOW-V2-PLAN §8.5, C1)**, at the page's
 * 450-line warning, and it DECIDES nothing. Every condition below is a value the page computed and
 * passes in, and every act a screen reports is emitted straight back for the page to perform — the
 * state (the draft, the consent, the ceremony, the unlock) stays where it was, so nothing about
 * setup order or reactivity moved. What moved is the ORDER of the `v-if` chain, which is the thing
 * the sections below are about. The form itself is the default slot, rendered in the page's own
 * scope, in the chain's last branch exactly where it stood.
 *
 * ⚠ `draft` is a `defineModel` passed through to `SignOffScreen`, the way `SignOffScreen` passes it to
 * its own fields: the same reactive object, mutated in place, never replaced.
 *
 * ── AND WHAT IT INVOLVES IS SAID BEFORE ANY OF IT IS ASKED (B7) ───────────────────────────────
 * An untouched link opens on how long this takes and what to have to hand, because the alternative is
 * that a driver finds out by walking it. It asks and writes nothing, which is why it can sit ahead of
 * the consent without disturbing the rule below — see `ApplyExpectations.vue`.
 *
 * ── NOTHING HAPPENS BEFORE THE 7001(c) CONSENT (A4) ───────────────────────────────────────────
 * §390.32(d) makes an electronic §391.21 application conditional on including proof that the driver
 * agreed to transact electronically, so that agreement is the first screen. While the wording is
 * still draft nothing is asked and the link behaves as it did before — the server says which, and
 * the page does not decide it for itself.
 *
 * ── A v2 LINK WALKS PART 1 WHERE A LEGACY ONE WAS ASKED ITS IDENTITY (C3a, §6.2) ─────────────
 * Part 1 sits exactly where the identity screen sat — after the consent, before the permissions —
 * because it is what writes the identity now (D-AW3), and the server refuses a v2 link's permissions
 * until it is finished. A link has one or the other, never both (`usePartOneStep`).
 *
 * ── THE AUTHORIZATIONS ARE SIGNED BEFORE THE FORM, NOT AFTER (A5, D-APP4) ─────────────────────
 * §391.21(b)'s certification is the LAST act of an application, and submitting is what makes the
 * application exist — so anything that has to happen with it has to happen before it. The order on
 * this page is therefore: consent → identity (AF3, D-AF1) → the permissions → the form → certify.
 *
 * While any instrument is still draft wording the ceremony is skipped entirely and the instruments
 * are shown read-only on the last screen, as they were before A5 — the server refuses those
 * signatures (Q-H3), and a ceremony nobody can complete would be a wall across the application.
 *
 * ── AND EACH BRANCH SAYS WHICH SCREEN IT IS (AW14, C3d3a) ────────────────────────────────────
 * An `ApplyScreenMark` first in every branch names it for the screen reports (`useScreenEvents.ts`),
 * provided here because this is where the chain is. The name sits beside the condition it describes,
 * so there is no second copy of the chain to drift from this one.
 */
const props = defineProps<{
  token: string;
  invitation: ReturnType<typeof useApplyInvitationQuery>;
  submitted: boolean;
  awaitingReview: boolean;
  /** F5: the office's open questions and the driver's two acts on them (`askAgain.ts`). */
  ask: ReturnType<typeof useAskAgain>;
  expectationsNeeded: boolean;
  ceremonyAvailable: boolean;
  esignConsent: ApplyEsignConsent | null;
  consentNeeded: boolean;
  consenting: boolean;
  consentFailed: boolean;
  partOneNeeded: boolean;
  partOneInputs: PartOneInputs | null;
  refreshPartOne: () => Promise<PartOneInputs | null>;
  ceremonyNeeded: boolean;
  /** AS-3 (D-AS9): a link sent for the document photos, still on them (`partsLink.ts`). */
  photosNeeded: boolean;
  /** AS-3: everything a parts link was sent for is done, and no form has been sent. */
  partsDone: boolean;
  releases: ApplyRelease[];
  waitingForApplication: boolean;
  awaitingOffice: boolean;
  locked: boolean;
  awaitingSignature: boolean;
  packetStops: ApplyPacketStop[];
  packetAdopted: { signature: string | null; initials: string | null } | null;
  sending: boolean;
  sendError: string | null;
  /** The filing rules' refusals at the final send — `SignOffScreen` is the only place they can be seen. */
  sendIssues: readonly SectionIssue[];
}>();
const draft = defineModel<ApplicationDraft>("draft", { required: true });
provideScreenEvents(toRef(props, "token"));
// The dead card's words (Q-AW56 (e)). Here and not in the page: it reads the device, decides nothing
// the page holds, and the card it feeds is this file's.
const deadCopy = useLinkMemo(toRef(props, "token"), props.invitation);
/** Each open question's answer, in the words its own screen prints above it. */
const askLabels = computed(() => Object.fromEntries(props.ask.open.value.map((q) => [q.id, askAgainIssue(q, draft.value).label])));
const emit = defineEmits<{
  begin: [];
  agree: [];
  partOneDone: [];
  ceremonyDone: [];
  photosDone: [];
  unlocked: [released: Released];
  send: [];
}>();
</script>

<template>
  <div v-if="invitation.isLoading.value" class="text-sm text-ink-muted">{{ APPLY_COPY.page.opening }}</div>

  <!-- Every dead link answers identically by design; the page repeats what it was told and offers
       the only action that can help, which is to ask the carrier for a new link. The one exception is
       the device's own: where THIS phone finished Part 1 on the link and its time has since run out,
       the card says so (Q-AW56 (e), `linkMemo.ts`) — the server was still asked nothing it refuses. -->
  <BaseCard v-else-if="invitation.isError.value">
    <h1 class="text-lg font-semibold text-ink">{{ deadCopy.heading }}</h1>
    <p class="mt-2 text-sm text-ink-muted">{{ deadCopy.body }}</p>
  </BaseCard>

  <!-- What happened, not what will (A1). The old copy promised signing that this page could not
       deliver — submitting killed the link the promise was made on — and D-APP4 moves the signing
       ahead of the certification, so there is no longer a later step to promise. -->
  <template v-else-if="submitted">
    <ApplyScreenMark name="filed" />
    <ApplicationFiledCard
      :token="token"
      :carrier="invitation.data.value?.carrier ?? ''"
      :road-test-certificate="invitation.data.value?.roadTestCertificate ?? null"
      :handbook="invitation.data.value?.handbook ?? null"
      :packet-places="packetStops.length"
    />
  </template>

  <!-- F4/D-AX11: handed over, and not yet approved. The driver has done everything they can do for
       the moment, and the screen says so rather than leaving them on a form with a spent button. -->
  <!-- F5 (0607): the office is waiting on the driver, so the wait screen is its questions. ⚠ Before the
       date-of-birth gate, like the wait screens: it prints the office's words and which question, never an answer. -->
  <BaseCard v-else-if="ask.asking.value">
    <ApplyScreenMark name="wait.review" />
    <AskAgainScreen
      :carrier="invitation.data.value?.carrier ?? ''"
      :questions="ask.open.value"
      :labels="askLabels"
      :opened="ask.opened.value"
      :sending="ask.sending.value"
      :failed="ask.failed.value"
      @answer="ask.answer"
      @send="ask.send"
    />
  </BaseCard>

  <BaseCard v-else-if="awaitingReview">
    <ApplyScreenMark name="wait.review" />
    <ApplyWaitScreen
:token="token" :carrier="invitation.data.value?.carrier ?? ''" :phases="invitation.data.value?.phases ?? null" :owes="invitation.data.value?.owes ?? []" :heading="APPLY_COPY.handoff.waitingHeading" :note="APPLY_COPY.handoff.waitingNote"
      :body="APPLY_COPY.handoff.waitingBody(invitation.data.value?.carrier ?? '')" />
  </BaseCard>

  <!-- B7. ⚠ Ahead of the consent gate below, and this does not disturb D-APP5: A4's ruling is that
       nothing is ASKED and nothing is WRITTEN before the 7001(c) consent, and this screen does
       neither. `signFirst` covers both things signed before the form — the consent and the ceremony
       flip together, because both are gated on the same wording being published. -->
  <BaseCard v-else-if="expectationsNeeded">
    <ApplyScreenMark name="expectations" />
    <ApplyExpectations
      :carrier="invitation.data.value?.carrier ?? ''"
      :sign-first="ceremonyAvailable || Boolean(esignConsent?.required)"
      @start="emit('begin')"
    />
  </BaseCard>

  <!-- A4/D-APP5: §390.32(d) requires proof of 15 U.S.C. 7001(c) consent behind an electronic
       §391.21 application, so this is the first thing on the link and nothing writes before it. -->
  <BaseCard v-else-if="consentNeeded && esignConsent">
    <ApplyScreenMark name="consent" />
    <EsignConsentGate
      :consent="esignConsent"
      :carrier="invitation.data.value?.carrier ?? ''"
      :working="consenting"
      :failed="consentFailed"
      @agree="emit('agree')"
    />
  </BaseCard>

  <BaseCard v-else-if="partOneNeeded && partOneInputs">
    <ApplyScreenMark name="part1" />
    <PartOneFlow
:token="token" :carrier="invitation.data.value?.carrier ?? ''" :inputs="partOneInputs"
      :refresh="refreshPartOne" @done="emit('partOneDone')" />
  </BaseCard>

  <!-- A5/D-APP7: one instrument per screen, one act each. FCRA §604(b)(2) requires each
       disclosure to stand alone, so there is nothing else on screen while one is showing. -->
  <BaseCard v-else-if="ceremonyNeeded">
    <ApplyScreenMark name="ceremony" />
    <SigningCeremony
      :token="token"
      :releases="releases"
      :already-signed="invitation.data.value?.releasesSigned ?? []"
      :carrier="invitation.data.value?.carrier ?? ''"
      :captures="invitation.data.value?.captures ?? []"
      :adoptions="invitation.data.value?.adoptions"
      @done="emit('ceremonyDone')"
    />
  </BaseCard>

  <!-- AS-3 (D-AS9): a link the office sent for the document photos. The application's own list, under
       its own heading; "I'm done" ends the visit, never an upload — each photo is sent as it is confirmed. -->
  <template v-else-if="photosNeeded">
    <ApplyScreenMark name="documents" />
    <div>
      <h1 class="text-2xl font-semibold text-ink">{{ APPLY_COPY.partsLink.photosHeading(invitation.data.value?.carrier ?? '') }}</h1>
      <p class="mt-1 text-sm text-ink-muted">{{ APPLY_COPY.partsLink.photosIntro }}</p>
    </div>
    <BaseCard>
      <DocumentCaptureFields :token="token" :captures="invitation.data.value?.captures ?? []" bare />
    </BaseCard>
    <div class="flex justify-end">
      <BaseButton variant="primary" data-photos-done @click="emit('photosDone')">{{ APPLY_COPY.partsLink.photosDone }}</BaseButton>
    </div>
  </template>

  <!-- AS-3: everything this link was sent for is done. Ahead of the permissions wait below, whose words
       promise an application link that a parts link may never be sent. -->
  <BaseCard v-else-if="partsDone">
    <ApplyScreenMark name="parts.done" />
    <ApplyWaitScreen
:token="token" :carrier="invitation.data.value?.carrier ?? ''" :phases="invitation.data.value?.phases ?? null" :owes="invitation.data.value?.owes ?? []" :heading="APPLY_COPY.partsLink.doneHeading" :note="APPLY_COPY.partsLink.doneNote"
      :body="APPLY_COPY.partsLink.doneBody(invitation.data.value?.carrier ?? '')" />
  </BaseCard>

  <!-- AF4 (plan §3.1 row 5): permissions in, form not sent. Before the unlock gate: nothing is shown. -->
  <BaseCard v-else-if="waitingForApplication">
    <ApplyScreenMark name="wait.permissions" />
    <ApplyWaitScreen
:token="token" :carrier="invitation.data.value?.carrier ?? ''" :phases="invitation.data.value?.phases ?? null" :owes="invitation.data.value?.owes ?? []" :heading="APPLY_COPY.permissionsReceived.heading" :note="APPLY_COPY.permissionsReceived.note"
      :body="APPLY_COPY.permissionsReceived.body(invitation.data.value?.carrier ?? '')">
      <!-- §6.2 screen 20: a v2 link's "done" — and what the driver can do meanwhile. -->
      <PartOneClearinghouse :carrier="invitation.data.value?.carrier ?? ''" />
    </ApplyWaitScreen>
  </BaseCard>

  <!-- AF5 (plan §3.1 row 9): approved, and signing happens in the office. Before the unlock gate: it
       prints nothing of the application. -->
  <BaseCard v-else-if="awaitingOffice">
    <ApplyScreenMark name="wait.office" />
    <ApplyWaitScreen
:token="token" :carrier="invitation.data.value?.carrier ?? ''" :phases="invitation.data.value?.phases ?? null" :owes="invitation.data.value?.owes ?? []" :heading="APPLY_COPY.signInOffice.heading" :note="APPLY_COPY.signInOffice.note"
      :body="APPLY_COPY.signInOffice.body(invitation.data.value?.carrier ?? '')" />
  </BaseCard>

  <!-- A2/D-APP16: the draft holds a date of birth, so the bare link does not read it back. One
       question, asked only when there is something to protect. -->
  <template v-else-if="locked">
    <ApplyScreenMark name="unlock" />
    <DraftUnlockGate
      :token="token"
      :carrier="invitation.data.value?.carrier ?? ''"
      @unlocked="emit('unlocked', $event)"
    />
  </template>

  <!-- F4/D-AX12: approved, and waiting for the signature. ⚠ After the date-of-birth gate above, not
       before it: this screen prints the whole application, and D-APP16 exists because an application
       link is forwarded in email and read on a shared phone. -->
  <BaseCard v-else-if="awaitingSignature">
    <ApplyScreenMark name="signoff" />
    <SignOffScreen
      v-model="draft"
      :token="token"
      :carrier="invitation.data.value?.carrier ?? ''"
      :today="invitation.data.value?.carrierToday ?? null"
      :edits="invitation.data.value?.edits ?? []"
      :captures="invitation.data.value?.captures ?? []"
      :stops="packetStops"
      :adopted-marks="packetAdopted"
      :adoptions="invitation.data.value?.adoptions"
      :sending="sending"
      :error="sendError"
      :issues="sendIssues"
      @send="emit('send')"
    />
  </BaseCard>

  <!-- The form itself — the chain's last branch, rendered in the page's scope (see the header). -->
  <template v-else-if="invitation.data.value">
    <slot />
  </template>
</template>
