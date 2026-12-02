<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
import { CLOSE_APPLICATION_PERMISSION, rowOfStep, type Driver, type HiringStepKey } from "@silvicom/shared";
import { supabase } from "@/lib/supabase";
import PageHeader from "@/components/ui/PageHeader.vue";
import { QueryState, NotFoundError, isNotFound } from "@silvicom/ui";
import DispositionSection from "@/features/recruitment/DispositionSection.vue";
import ApplicantDocumentsSection from "@/features/recruitment/ApplicantDocumentsSection.vue";
import HiringChecklistCard from "@/features/recruitment/HiringChecklistCard.vue";
import HiringStepDrawer from "@/features/recruitment/HiringStepDrawer.vue";
import HireDrawer from "@/features/recruitment/HireDrawer.vue";
import CarrierStepDrawer from "@/features/recruitment/CarrierStepDrawer.vue";
import { useSessionStore } from "@/stores/session";
import ApplicationReviewDrawer from "@/features/apply/ApplicationReviewDrawer.vue";
import { describeOfficeEdit } from "@/features/apply/fieldLabels";
import ApplicantNotesPanel from "@/features/recruitment/ApplicantNotesPanel.vue";
import ApplicantActivityList from "@/features/recruitment/ApplicantActivityList.vue";
import ApplicantSummaryCard from "@/features/recruitment/ApplicantSummaryCard.vue";
import { AppButton as BaseButton } from "@silvicom/ui";
import OrderTestDrawer, { type OrderSeed } from "@/components/medstop/OrderTestDrawer.vue";
import CloseOrderDrawer from "@/components/medstop/CloseOrderDrawer.vue";
import type { MedstopCloseStatus } from "@silvicom/shared";
import { useRefreshDrugTestStep } from "@/features/recruitment/useApplicantScreening";
import { useApplicantChecklistQuery } from "@/features/recruitment/useApplicantChecklist";
import {
  liveApplicationInvitation,
  useApplicationInvitesQuery,
} from "@/features/recruitment/useApplicationInvites";

/**
 * One applicant's hire — the checklist, and the drawer behind every row (B6, `HIRING-UI-PLAN.md` §4.2).
 *
 * ── WHAT CHANGED AT B6, AND THE SENTENCE IT HAS TO MAKE TRUE ──────────────────────────────────
 * *A recruiter can do the next thing for an applicant without leaving the page.* Until B6 this page
 * was five sections stacked by regulation, and doing the next thing meant knowing which of them held
 * it — or, for five of the twelve steps, knowing to go to an entirely different page. Now the
 * checklist leads, every row opens the work behind it, and the lead action is a button rather than a
 * sentence.
 *
 * ── THE FIVE SECTIONS ARE NOT REWRITTEN, BUT THEY DO NOT MAP ONE-TO-ONE EITHER ────────────────
 * ⚠ §4.2 says *"each becomes a step's drawer body"*. Measured against the fold on 2026-09-18 that is
 * not a mapping that exists: **five of the twelve emitted steps have a body and seven do not**, and
 * three of the five sections are not steps at all. `hiringStepDrawers.ts` carries the full argument
 * and the resolution; what matters here is the one section that stayed on the page.
 *
 * ⚠ **`DispositionSection` is NOT behind a row, and that is a ruling rather than an oversight.**
 * Recording that an application ended — declined, withdrawn, no response (0238) — is not one of
 * D-HM9's fourteen steps and must not become one: it is how the whole process EXITS, and the
 * checklist describes the process. Putting it behind a step's row would have meant inventing a
 * fifteenth step for it, which is the invented-capability half of `CLAUDE.md`'s *no workarounds*.
 * So it stays a section, below the checklist, where the act it performs is about the application and
 * not about any step in it.
 *
 * ── AND ONE DRAWER CANNOT OPEN INSIDE ANOTHER ─────────────────────────────────────────────────
 * ⚠ `ApplicationReviewDrawer` is itself a `SlideOver`, and it lives in `features/apply` — which
 * `features/recruitment` may not import (`lint:boundaries`). Both facts point the same way: the step
 * drawer EMITS `review` and this page swaps one drawer for the other. Two dialogs open at once is a
 * focus trap inside a focus trap, and the boundary rule was already the reason the old page owned
 * this drawer rather than the invitation card.
 */
const route = useRoute();
const id = computed(() => String(route.params.id ?? ""));

const checklistQ = useApplicantChecklistQuery(id);
const invitesQ = useApplicationInvitesQuery(id);

/**
 * The live invitation — the newest that is not revoked — which is what the review drawer opens.
 *
 * ⚠ Read through `liveApplicationInvitation` rather than a `.find()` here. That rule exists on the
 * server too and the two must agree; before B4 they did not, and the same driver could be described
 * by two different applications on two adjacent surfaces.
 */
const live = computed(() => liveApplicationInvitation(invitesQ.data.value ?? []));
const invitationId = computed(() => live.value?.id ?? null);

const driverQ = useQuery({
  queryKey: ["driver-detail", id],
  enabled: computed(() => Boolean(id.value)),
  queryFn: async (): Promise<Driver> => {
    const { data, error } = await supabase.from("drivers").select("*").eq("id", id.value).maybeSingle();
    if (error) throw new Error(error.message);
    // No row is not-found (F21): the page drew an "Applicant" checklist that could not load, for
    // somebody who was never on file.
    if (!data) throw new NotFoundError("That applicant is not on file.");
    return data as Driver;
  },
});
const driver = driverQ.data;
const missing = computed(() => isNotFound(driverQ.error.value));

/**
 * The step whose drawer is open — its KEY, and the row itself derived from the live fold.
 *
 * ── ⚠ THE ROW IS DERIVED BECAUSE A STORED ONE GOES STALE UNDER ITS OWN READER (D1) ────────────
 * It held the `HiringStep` object until 2026-09-19, which is a COPY of one element of a response.
 * Recording an act from inside the drawer refetches the checklist — the list behind it went green
 * and the header count moved — and the open drawer went on showing *"Waiting on you"* over the
 * record that had just been filed, with the form still asking for it. Found by filing one in a
 * browser; every test was green, because a test that mounts the drawer with a prop cannot see that
 * the page never changes the prop.
 *
 * ⚠ Null is closed. There is no "which drawer" state beside this, and the drawer closes by itself
 * if the fold ever stops emitting the step — which is the honest response to a row that no longer
 * exists, rather than a panel describing something the server no longer reports.
 *
 * ⚠ §14 (D-OF2): the drawer opens a ROW, and the key held here may name either half of one — a
 * `?step=medical_certificate` link from the close drawer opens the driving-record row that holds it.
 * An unlisted step (previous employers, D-OF3) is in no row, so its link opens nothing.
 */
const openStepKey = ref<HiringStepKey | null>(null);
const openRowOf = computed(() => {
  const c = checklistQ.data.value;
  return c && openStepKey.value ? rowOfStep(c.rows ?? [], openStepKey.value) : null;
});
const reviewing = ref<string | null>(null);

/**
 * §10 CE2: one of the carrier's own steps. By id, read back from the fold like `openStep`, so the
 * drawer shows the row's latest act after a save refetches the checklist.
 */
const openCarrierId = ref<string | null>(null);
const openCarrier = computed(
  () => checklistQ.data.value?.carrierSteps?.find((s) => s.id === openCarrierId.value) ?? null,
);

/** One drawer at a time: opening the review closes the step it was opened from. */
function openReview(invitation: string): void {
  openStepKey.value = null;
  reviewFocus.value = null;
  reviewing.value = invitation;
}

/**
 * Step 6 (APPLICATION-FIX-PLAN F3c part 2): the Permissions and Road-test steps send the office to the
 * application's card to correct the date of birth and licence, rather than keeping an editor of their own.
 * The review opens at those rows, and closing it brings back the step the office came from — they went
 * to fix one answer, not to leave the step.
 */
const reviewFocus = ref<string | null>(null);
const returnTo = ref<HiringStepKey | null>(null);
function correctIdentity(invitation: string): void {
  returnTo.value = openStepKey.value;
  openStepKey.value = null;
  reviewFocus.value = "date_of_birth";
  reviewing.value = invitation;
}
/**
 * ⚠ The page's own driver read is what the steps show the identity from (`:identity="driver"`), and a
 * correction on the card changes that row: re-read it, or the step reopens with the licence as it was.
 */
function closeReview(): void {
  reviewing.value = null;
  reviewFocus.value = null;
  void driverQ.refetch();
  if (returnTo.value) openStepKey.value = returnTo.value;
  returnTo.value = null;
}

/**
 * D-1 (HIRING-WORKFLOW-AUDIT-2026-10-31 §9 P2): the Hired row opens the hire itself — `HireDrawer`,
 * the same drawer the board opens — not a step drawer with nothing in it. Gated as the board gates it
 * (the carrier's "Close an application" switch, the gate `POST /api/recruitment/hire` reads); anybody
 * else, and a hire already done, get the step drawer, which says what to do.
 */
const session = useSessionStore();
const canHire = computed(() => session.hasPermission(CLOSE_APPLICATION_PERMISSION));
const hiring = ref(false);
// §9 P4: `?step=<key>` opens that row — the hire drawer's "Open" beside a federal check lands here.
watch(
  () => route.query.step,
  (step) => {
    if (typeof step === "string" && step) {
      // The hire drawer's "Open" beside a federal check lands here: swap one drawer for the other.
      hiring.value = false;
      openStepKey.value = step as HiringStepKey;
    }
  },
  { immediate: true },
);
function openRow(step: { key: HiringStepKey; state: string }): void {
  // §14 D-OF5: the "Application closed" row — the close drawer, for anybody who may close it.
  if (step.key === "hired" && canHire.value && step.state !== "done") {
    openStepKey.value = null;
    hiring.value = true;
    return;
  }
  openStepKey.value = step.key;
}

/** UX4 (MEDSTOP-PLAN §7A.5): the drug-test step's pre-employment order, swapped in the same way. */
const ordering = ref<OrderSeed | null>(null);
const refreshDrugTestStep = useRefreshDrugTestStep();
function openOrder(order: { medstopId: string; zip: string | null; locationId?: string | null }): void {
  openStepKey.value = null;
  closing.value = null;
  ordering.value = { kind: "applicant", medstopId: order.medstopId, zip: order.zip, locationId: order.locationId ?? null, name: driver.value?.full_name ?? "Applicant" };
}

/** MSO3 (D-MSO4): a pre-employment negative-dilute result's recollection, from the step (result readers only). */
function openRecollection(test: { testId: string; medstopId: string; collectedOn: string | null; zip: string | null }): void {
  openStepKey.value = null;
  closing.value = null;
  ordering.value = { kind: "recollection", reason: "PRE-EMPLOYMENT", name: driver.value?.full_name ?? "Applicant", ...test };
}

/** MSO2 (D-MSO3): closing the step's open order, swapped in the same way; "Order again" swaps to the order drawer. */
const closing = ref<{ requestId: string; status: MedstopCloseStatus } | null>(null);
function openClose(request: { requestId: string; status: MedstopCloseStatus }): void {
  openStepKey.value = null;
  closing.value = request;
}
</script>

<template>
  <div class="space-y-6">
    <PageHeader
      :title="driver?.full_name ?? 'Applicant'"
      description="Everything needed before this application can be closed, and who owes the next move."
    >
      <!-- The Send panel lives in the invitation step (`SendPartsPanel`); the header opens that step, as the
           Drivers page's header opens its own drawers (Applicants redesign, 2026-12-01). -->
      <template v-if="driver?.status === 'applicant' && !missing" #actions>
        <BaseButton data-test="send-to-applicant" @click="openStepKey = 'invitation_sent'">Send to applicant</BaseButton>
      </template>
    </PageHeader>

    <!-- The applicant's own read: loading, failure with a Retry, or the not-found answer that
         replaces the page (F21). The checklist below has its own read and its own states. -->
    <QueryState
      :loading="driverQ.isPending.value"
      :error="driverQ.isError.value ? driverQ.error.value : null"
      :retrying="driverQ.isFetching.value"
      loading-text="Loading the applicant…"
      error-text="Could not load the applicant."
      not-found-text="That applicant is not on file. They may have been removed, or the link is incomplete."
      @retry="driverQ.refetch()"
    />

    <template v-if="!missing">
      <!--
        Applicants redesign (owner, 2026-12-01, "build it"): the work and the record side by side on a wide
        screen, the summary and its next step first. ⚠ This moves §9 P10's notes-above-the-work: on a wide
        screen the notes and the activity are still at the top, in the side column; on a narrow one they
        come after the work, because two screens of notes before the step that is waiting was the audit's
        finding. The other record pages keep one column; this one splits only from 1400 px, measured: at a
        1280 px window with the sidebar open the work column was 479 px and the checklist's step names clipped
        under their badges, at 1440 it is 639 px and every row reads (screenshots, 2026-12-02).
      -->
      <div class="grid grid-cols-1 gap-6 min-[1400px]:grid-cols-[minmax(0,1fr)_22rem] min-[1400px]:items-start">
      <div class="min-w-0 space-y-6">
      <ApplicantSummaryCard
        :driver="driver ?? null"
        :checklist="checklistQ.data.value ?? null"
        :invited-at="live?.parts_sent_at ?? live?.created_at ?? null"
        :email="(driver as { email?: string | null } | undefined)?.email ?? live?.email ?? null"
        @open="openRow($event)"
      />

      <HiringChecklistCard
        :lead-action="false"
        :driver-id="id"
        :checklist="checklistQ.data.value ?? null"
        :loading="checklistQ.isLoading.value"
        :error="checklistQ.error.value ? 'Could not load the hiring checklist.' : null"
        :retrying="checklistQ.isFetching.value"
        @retry="checklistQ.refetch()"
        @open="openRow($event)"
        @open-carrier="openStepKey = null; openCarrierId = $event.id"
      />

      <!-- §14 D-OF7 (owner, 2026-11-03): the "How this checklist is worked out" panel is gone — the
           rows say what each step needs, and the office did not read the panel. -->

      <!-- §9 P9: the applicant's papers, and the office's upload beside them. -->
      <ApplicantDocumentsSection :driver-id="id" />

      <!-- Not a step: how an application ENDS without a hire (0238). See the header for why it did not
           go behind a row. -->
      <DispositionSection :driver-id="id" :driver-status="driver?.status ?? ''" />
      </div>

      <!-- The record: what the office knows and what has happened. The activity names an office correction
           in the applicant form's own words, which only this page may import. -->
      <aside class="min-w-0 space-y-6" aria-label="Notes and activity">
        <ApplicantNotesPanel :driver-id="id" />
        <ApplicantActivityList :driver-id="id" :describe-edit="describeOfficeEdit" />
      </aside>
      </div>

      <HiringStepDrawer
        :open="openRowOf !== null"
        :row="openRowOf"
        :driver-id="id"
        :driver-status="driver?.status ?? ''"
        :invitation-id="invitationId"
        :identity="driver ?? null"
        @close="openStepKey = null"
        @review="openReview"
        @correct-identity="correctIdentity"
        @order-test="openOrder"
        @close-order="openClose"
        @recollect="openRecollection"
        @open-step="openStepKey = $event"
      />

      <!-- Reading the answers, correcting them, and approving them so the applicant can sign. The
           owner's words: *"complete application should be reviewable and editable on our side in
           dashboard and after that when approved and reviewed we should send it back to driver for
           signing"* — and until F4 there was no surface that showed a filed application at all. -->
      <ApplicationReviewDrawer
        :open="reviewing !== null"
        :invitation-id="reviewing"
        :focus="reviewFocus"
        @close="closeReview"
      />

      <OrderTestDrawer :open="ordering !== null" :seed="ordering" @close="ordering = null" @placed="refreshDrugTestStep(id)" />
      <CloseOrderDrawer :open="closing !== null" :request="closing" @close="closing = null" @closed="refreshDrugTestStep(id)" @order-again="openOrder" />

      <CarrierStepDrawer :open="openCarrier !== null" :driver-id="id" :step="openCarrier" @close="openCarrierId = null" />
      <HireDrawer :open="hiring" :driver-id="id" :full-name="driver?.full_name ?? ''" @close="hiring = false" />
    </template>
  </div>
</template>
