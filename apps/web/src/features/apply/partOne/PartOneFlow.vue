<script setup lang="ts">
import { computed, ref, toRef, watch } from "vue";
import { AppButton as BaseButton, AppCallout } from "@silvicom/ui";
import PartOneOtherLicences from "./PartOneOtherLicences.vue";
import PartOnePhoto from "./PartOnePhoto.vue";
import PartOneRights from "./PartOneRights.vue";
import PartOneScanConfirm from "./PartOneScanConfirm.vue";
import { isPhotoScreen, photoDone, type PartOneScreen, type PhotoScreen } from "./partOneScreens";
import { useHandoffPoll, useIsDesktop } from "./useDesktopHandoff";
import { usePartOne, type PartOneInputs } from "./usePartOne";
import { usePartOneWizard } from "./usePartOneWizard";
import WizardScreen from "@/features/apply/wizard/WizardScreen.vue";
import { useApplyScreen } from "@/features/apply/useScreenEvents";
import { partOneScreenName } from "@silvicom/shared";
import { APPLY_COPY } from "@/features/apply/strings";

/**
 * Part 1 — "Get started" — as a linear stepper (APPLICATION-FLOW-V2-PLAN.md §6.2, D-AW11, AW3, C3a).
 *
 * ── WHERE IT SITS ─────────────────────────────────────────────────────────────────────────────
 * After the welcome (screen 1, `ApplyExpectations`) and the 7001(c) consent (screen 2), which exist and
 * are unchanged; before the six permissions (screens 14–19, the existing ceremony), which the server
 * refuses on a v2 link until Part 1 is finished (`intake_incomplete`). So this walks screens 3–11 and
 * 12 — the CDL's two photographs first, so its barcode can fill screens 3–5 (Q-AW31, `PART_ONE_SCREENS`)
 * — and its last Continue is `complete_applicant_intake`: the stamp, and the photographs filed.
 * Screen 11, the selfie (AW6, Q-AW5 (a)), is a photo screen like 8–10; screen 13 (adopt a signature)
 * is C3s's (D-AW15).
 *
 * ── LINEAR, ONE THING PER SCREEN ──────────────────────────────────────────────────────────────
 * A stepper, not the task list Part 2 gets (D-AW11): Part 1 is nine minutes, its order is the order the
 * office needs the facts in, and a driver on a phone is served by "Step 4 of 10" and one Continue. Back
 * is always there; a returning applicant opens on the first screen still owed (`resumeScreen`).
 *
 * Since F4 PR 1 (D-AM2) the typed pages are cut one question to a screen, generated from the fact
 * catalogue (`usePartOneWizard`, `WizardScreen`): "about" is the phone, then the date of birth; the CDL
 * is its card, class, expiration and endorsements. A page still saves as one, on its last screen, so
 * "Step n of m" counts screens while posting, resuming and the screen reports stay per page.
 *
 * ⚠ The photo screen is keyed by screen: `useApplicationCaptures` reads its slot list once, at setup, so
 * a reused instance would keep photographing the CDL's front on the medical-card screen.
 */
const props = defineProps<{
  token: string;
  carrier: string;
  inputs: PartOneInputs;
  refresh: () => Promise<PartOneInputs | null>;
}>();
const emit = defineEmits<{ done: [] }>();

const copy = APPLY_COPY.partOne;
const flow = usePartOne(toRef(props, "token"), toRef(props, "inputs"), props.refresh, () => emit("done"));
useApplyScreen(() => partOneScreenName(flow.screen.value));
const answers = flow.answers;
// F4 PR 1: the typed pages one question per screen, generated from the fact catalogue.
const wizard = usePartOneWizard(flow);

const HEADINGS: Record<Exclude<PartOneScreen, PhotoScreen>, string> = {
  about: copy.about.heading,
  address: copy.address.heading,
  licence: copy.licence.heading,
  otherLicences: copy.otherLicences.heading,
  screening: copy.screening.heading,
  rights: copy.rights.heading,
};
const heading = computed(() => {
  // U2: the scan's confirmation is asked before the page it opens, under its own words.
  if (wizard.confirming.value) return copy.scan.heading;
  const s = flow.screen.value;
  return isPhotoScreen(s) ? copy.photo[s].heading : HEADINGS[s];
});
const intro = computed(() => {
  if (wizard.confirming.value) return copy.scan.intro;
  switch (flow.screen.value) {
    case "about": return copy.about.intro(props.carrier);
    case "address": return copy.address.intro;
    case "licence": return copy.licence.intro;
    case "screening": return copy.screening.intro;
    case "rights": return copy.rights.intro(props.carrier);
    default: return null;
  }
});
const action = computed(() => {
  // "Yes, that's right" while every fact stands as read; once one is marked, the button only moves on.
  if (wizard.confirming.value) return wizard.fixing.value.length === 0 ? copy.scan.yes : copy.next;
  return flow.screen.value === "rights" ? copy.rights.acknowledge : copy.next;
});

/**
 * A photograph taken and not yet sent (§6.6.1: nothing uploads before "Use this photo"). Continue would
 * ask the server, find the slot empty and say "Take the photo" to a driver looking at the photo they took
 * — so it says which button to press instead, and asks the server nothing.
 */
const holding = ref(false);
const unsent = ref(false);
watch(flow.screen, () => {
  holding.value = false;
  unsent.value = false;
});
watch(holding, (held) => {
  if (!held) unsent.value = false;
});
/**
 * §6.6.6 (C3b2b2): on a computer, the photo usually comes from the phone, through the same link. While
 * this screen's slot is empty and nothing is held here, re-read the bundle; when the phone's photo is
 * on it, move on — through `next`, so the server's own answer (`photoDone`) is what advances the page.
 *
 * ⚠ "Empty" is decided ON ARRIVAL at the screen (`emptyOnArrival`), not from `inputs` live: the poll's
 * own read is what puts the photo into `inputs`, so a live test turned itself off in the same tick that
 * found the photo, and the page never moved (caught by ApplyPage's "moves on by itself" test).
 *
 * A screen reached by that automatic move whose slot is ALREADY filled — the phone took both sides of
 * the CDL before this tab noticed the first — moves on again, so the desktop follows the phone. A screen
 * reached any other way (Back, a resumed visit) with its slot filled waits for Continue, as anywhere.
 */
const desktop = useIsDesktop();
const photoScreen = computed(() => (isPhotoScreen(flow.screen.value) ? flow.screen.value : null));
const hasSlot = (s: PartOneScreen): boolean => props.inputs.captures.some((c) => c.slot === s);
const emptyOnArrival = ref(false);
let followingPhone = false;
watch(
  flow.screen,
  (s) => {
    emptyOnArrival.value = isPhotoScreen(s) && !hasSlot(s);
    if (followingPhone && desktop.value && isPhotoScreen(s) && hasSlot(s)) {
      void flow.next();
      return;
    }
    followingPhone = false;
  },
  { immediate: true },
);
const awaitingPhone = computed(
  () => desktop.value && emptyOnArrival.value && !holding.value && !flow.working.value,
);
useHandoffPoll(
  awaitingPhone,
  async () => {
    const s = photoScreen.value;
    const fresh = await props.refresh();
    return s !== null && fresh !== null && photoDone(s, fresh.captures, {});
  },
  () => {
    followingPhone = true;
    void flow.next();
  },
);

const otherLicences = ref<InstanceType<typeof PartOneOtherLicences> | null>(null);

function onContinue(): void {
  if (flow.kept.value) return flow.acknowledgeKept();
  if (flow.screen.value === "otherLicences" && otherLicences.value && !otherLicences.value.commitPending()) return;
  if (isPhotoScreen(flow.screen.value) && holding.value) {
    unsent.value = true;
    return;
  }
  void wizard.next();
}
</script>

<template>
  <section class="space-y-5">
    <div>
      <p class="text-xs font-medium text-ink-tertiary">{{ copy.step(wizard.step.value, wizard.steps.value) }}</p>
      <h1 class="mt-1 text-lg font-semibold text-ink">{{ heading }}</h1>
      <p v-if="intro" class="mt-2 text-sm text-ink-muted">{{ intro }}</p>
    </div>

    <!-- Answers on file that this page cannot re-post whole (the licence list, see `usePartOne`). -->
    <AppCallout v-if="flow.locked.value" tone="info">{{ APPLY_COPY.identityStep.lockedHint(carrier) }}</AppCallout>
    <template v-else>
      <AppCallout v-if="flow.onFile.value && !wizard.confirming.value" tone="info">{{ copy.onFile }}</AppCallout>
      <AppCallout v-if="wizard.prefilledHere.value" tone="info">{{ copy.fromLicence }}</AppCallout>
      <PartOneScanConfirm
        v-if="wizard.confirming.value"
        :answers="answers"
        :offered="wizard.offered.value"
        :fixing="wizard.fixing.value"
        @toggle="wizard.toggleFix"
      />
      <PartOneOtherLicences
        v-else-if="flow.screen.value === 'otherLicences'"
        ref="otherLicences"
        v-model:answers="answers"
        :errors="flow.errors.value"
      />
      <PartOnePhoto
        v-else-if="isPhotoScreen(flow.screen.value)"
        :key="flow.screen.value"
        v-model:answers="answers"
        :token="token"
        :carrier="carrier"
        :desktop="desktop"
        :photo="flow.screen.value"
        :captures="[...inputs.captures]"
        :errors="flow.errors.value"
        :reads-barcode="flow.readsBarcode.value"
        :barcode="flow.screen.value === 'cdl_back' ? flow.barcode.value : 'idle'"
        @staged="flow.licencePhotoStaged"
        @holding="holding = $event"
      />
      <PartOneRights v-else-if="flow.screen.value === 'rights' && inputs.summary" :summary="inputs.summary" />
      <template v-else-if="wizard.current.value">
        <WizardScreen :key="wizard.current.value.id" :screen="wizard.current.value" :binding="wizard.binding" @advance="onContinue" />
        <p v-for="problem in wizard.stray.value" :key="problem" class="text-sm text-danger-700" role="alert">{{ problem }}</p>
      </template>
    </template>

    <AppCallout v-if="flow.kept.value" tone="info">{{ copy.kept(carrier) }}</AppCallout>
    <p v-if="unsent" class="text-sm text-danger-700" role="alert">{{ copy.photo.unsent }}</p>
    <p v-if="flow.failure.value" class="text-sm text-danger-700" role="alert">{{ flow.failure.value }}</p>

    <div class="flex items-center justify-between gap-3">
      <BaseButton v-if="wizard.step.value > 1" variant="ghost" :disabled="flow.working.value" @click="wizard.back()">
        {{ copy.back }}
      </BaseButton>
      <span v-else />
      <BaseButton
        variant="primary"
        :disabled="flow.working.value"
        @click="onContinue"
      >
        {{ flow.working.value ? copy.working : action }}
      </BaseButton>
    </div>
  </section>
</template>
