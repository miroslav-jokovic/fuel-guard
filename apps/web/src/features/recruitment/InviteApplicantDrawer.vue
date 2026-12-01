<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  FIRST_SEND_PARTS, INVITE_TTL_DAYS_MAX, normaliseUsPhone, permissionsNeedPartOne, stoppedBeforeLinkExpires,
  type ApplicationInviteTextOutcome, type FirstSendPart,
} from "@silvicom/shared";
import { AppButton as BaseButton, AppCheckbox as BaseCheckbox, AppInput as BaseInput, AppFormField as FormField, AppRadioGroup } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import ApplicationLinkOnce from "@/features/recruitment/ApplicationLinkOnce.vue";
import { useCreateApplicant } from "@/features/recruitment/useCreateApplicant";
import { useRecruitingSettings } from "@/features/recruitment/useRecruitingSettings";
import {
  findApplicantMatches,
  useCreateApplicationInvite,
  useSendApplicationLinkAgain,
  type ApplicantMatch,
  type ApplicationInviteDelivery,
} from "@/features/recruitment/useApplicationInvites";

/**
 * The front door (U1, D-UI1).
 *
 * ── WHY THIS EXISTS AT ALL ─────────────────────────────────────────────────────────────────────
 * A0–A11b built a complete §391.21 application — consent, a four-instrument ceremony, seven screens,
 * staged photographs, a rendered PDF — and the only way to reach it was to create a driver by hand
 * under Fleet, open them, find the Employment tab and mint a link there. The board named after
 * applicants offered no way to make one. That is `RECRUITING-SYSTEM-PLAN.md` §4's own rule broken:
 * "a route reachable by no link is the P0b incident again".
 *
 * ── TWO CALLS, AND THE SECOND ONE'S FAILURE IS NAMED ───────────────────────────────────────────
 * There is no endpoint that creates an applicant and mints their invitation together, and inventing
 * one for the web's convenience would put a recruitment concern inside the roster route. So this
 * does them in sequence — and says which half succeeded when the second fails, because the halfway
 * state is REAL and recoverable: the applicant now exists on the board, and their row's own
 * Application card mints the link. A drawer that reported "could not invite" and left a person on
 * the board unexplained would be the worse of the two lies.
 *
 * ── THE LINK *IS* EMAILED FROM HERE, AND THIS SAID OTHERWISE FOR LONGER THAN IT WAS TRUE ──────
 * When this drawer was written there was no email transport, so the field was a note to the office
 * and the recruiter carried the link themselves. `deliverApplicationInvite` (applicationInvites.ts)
 * sends it now, and production has had `MAIL_PROVIDER=brevo` set throughout — so an address typed
 * here has been producing a real email while the hint beside it said the opposite.
 *
 * ⚠ The contradiction was visible on this very screen: `ApplicationLinkOnce`, rendered a few lines
 * below, has always headlined the success case "Emailed to …". A recruiter who read the hint and
 * believed it would send the link a second time by hand — or, worse, not send it at all on the
 * assumption somebody else would. Corrected 2026-09-14, found while pre-flighting A2.
 *
 * The field stays OPTIONAL, and that part was always right: the link is shown once here and is
 * copyable whatever happened to the email, because `delivery.sent === false` is an outcome the
 * recruiter acts on rather than an error — see `ApplicationLinkOnce`'s header for the three
 * different people the three failure reasons belong to.
 *
 * ── IT ASKS WHETHER THEY ARE ALREADY HERE FIRST (C2e, Q-AX6) ──────────────────────────────────
 * Production held four `Marija Varmeda` rows, one per press of this drawer, each with its own empty
 * application. So before creating anybody it asks the board for an applicant with the same name or
 * email — archived ones too, which is where those four were — and offers "Send them the link again" on
 * that record: their own application, their own link, nothing duplicated. "This is someone else" still
 * adds them; two drivers can share a name.
 *
 * ── THIS LINK'S LIFETIME (Q-AW41) ─────────────────────────────────────────────────────────────
 * Left blank, the new link lives the carrier's own lifetime (Settings → Recruiting), which the api reads —
 * the field shows it as its placeholder and never sends it back, so a carrier's later change is never
 * frozen into a value this drawer happened to hold. Typed, it is this one link's override. It applies to a
 * NEW invitation only: "Send them the link again" keeps the applicant's invitation and extends it by the
 * carrier's lifetime, as every other re-send does.
 *
 * ── INVITE BY TEXT, BEHIND AN ATTESTATION (Q-AW55, D-SMS11) ───────────────────────────────────
 * A mobile number and one checkbox — "this person asked us to text them the link". The text goes ONLY
 * with the box ticked: a number without it disables the button here and is refused by the api's schema
 * (`applicant_asked: true` is required beside the number), because the box is what the consent row
 * records and a text with nothing behind it is the message the toll-free verification was granted on
 * the promise of never sending. The number is checked as a US mobile before anybody is added, for
 * Q-AW51's reason: the api refuses it too, but only after the applicant exists. What became of the
 * text is said under the link (`ApplicationLinkOnce`), and a text that is not coming says so. The
 * number also goes on the applicant's row, so the office has it on file from the first minute.
 */
const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: []; created: [] }>();

const session = useSessionStore();
const toast = useToastStore();
const createApplicant = useCreateApplicant();
const createInvite = useCreateApplicationInvite();
const settingsQ = useRecruitingSettings();
const carrierDays = computed(() => settingsQ.data.value?.settings.invite_ttl_days ?? null);
/** When the carrier counts a driver as stopped — the office's alert (Q-AW50). */
const carrierHours = computed(() => settingsQ.data.value?.settings.reminder_after_hours ?? null);
const sendAgain = useSendApplicationLinkAgain();

/** Same gate the driver-page card uses — the section matrix, never a role literal. */
// SP5: the ORG'S answer (the `sections` claim), the one `requireSection("recruitment")` reads — not
// the shipped matrix, which an org's grant or narrowing of the section never reached.
const canInvite = computed(() => session.can("recruitment"));

const firstName = ref("");
const lastName = ref("");
const email = ref("");
/** Q-AW55: blank = no text. */
const mobile = ref("");
/** The attestation. Never pre-ticked; it is the one thing the consent row records. */
const askedForText = ref(false);
/** Blank = the carrier's lifetime. */
const linkDays = ref("");
/**
 * AS-4 (D-AS1, D-AS8): what the press does. `add` — on the board, nothing sent; `full` — the whole
 * application, as this drawer always did; `parts` — only the first parts ticked below.
 */
const sendMode = ref<"full" | "parts">("full");
/** Set by the press: "Add" puts them on the board and sends nothing, whatever is chosen below. */
const addOnly = ref(false);
const pickedParts = ref<FirstSendPart[]>([]);
const added = ref<{ name: string; driverId: string } | null>(null);
const partsRefusal = computed(() => {
  if (sendMode.value !== "parts") return null;
  if (pickedParts.value.length === 0) return "Choose at least one thing to send.";
  return permissionsNeedPartOne(pickedParts.value, { partOneFinished: false })
    ? "The permissions are signed after Part 1. Send Part 1 with them, or add them and finish Part 1 in the office first."
    : null;
});
const SEND_OPTIONS = [
  { value: "full", label: "The full application" },
  { value: "parts", label: "Only some parts" },
];
const PART_LABELS: Record<FirstSendPart, string> = {
  part1: "Part 1 — license, address, medical card, selfie",
  permissions: "Permissions to read and sign",
  documents: "Document photos",
};
const link = ref<string | null>(null);
const delivery = ref<ApplicationInviteDelivery | null>(null);
const text = ref<ApplicationInviteTextOutcome | null>(null);
/** Set only in the halfway state: the applicant exists and the invitation did not happen. */
const orphaned = ref<{ name: string; driverId: string } | null>(null);
/** Applicants already on the board who may be this person; null until asked (Q-AX6). */
const matches = ref<ApplicantMatch[] | null>(null);
const checking = ref(false);

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    firstName.value = "";
    lastName.value = "";
    email.value = "";
    mobile.value = "";
    askedForText.value = false;
    linkDays.value = "";
    link.value = null;
    delivery.value = null;
    text.value = null;
    orphaned.value = null;
    matches.value = null;
    sendMode.value = "full";
    pickedParts.value = [];
    added.value = null;
  },
);
// A changed name or email is a different question; the old answer must not stand for it.
watch([firstName, lastName, email], () => (matches.value = null));

const overrideDays = computed<number | undefined>(() => (linkDays.value.trim() === "" ? undefined : Number(linkDays.value)));
const daysValid = computed(() => {
  const d = overrideDays.value;
  return d === undefined || (Number.isInteger(d) && d >= 1 && d <= INVITE_TTL_DAYS_MAX);
});
/**
 * Q-AW51: a link that dies before its driver counts as stopped means the office is never alerted. Checked
 * HERE, before the applicant is added — the api refuses it too, but only after this drawer has created the
 * applicant, which would leave them without a link.
 */
const daysOutlastDelay = computed(() => {
  const d = overrideDays.value;
  return d === undefined || carrierHours.value === null || stoppedBeforeLinkExpires(d, carrierHours.value);
});
const daysError = computed(() => {
  if (!daysValid.value) return `Between 1 and ${INVITE_TTL_DAYS_MAX} days.`;
  if (!daysOutlastDelay.value) {
    return `At least ${Math.floor(carrierHours.value! / 24) + 1} days: a driver counts as stopped after ${carrierHours.value} hours, and the office is alerted only while the link is open.`;
  }
  return undefined;
});
/** The E.164 number to text, or null when the field is blank. `undefined` is a typed number that is not a US mobile. */
const textPhone = computed<string | null | undefined>(() =>
  mobile.value.trim() === "" ? null : (normaliseUsPhone(mobile.value) ?? undefined));
const mobileError = computed(() => {
  if (textPhone.value === undefined) return "That is not a US mobile number.";
  if (textPhone.value && !askedForText.value) return "The link is texted only when they asked for it — tick the box, or clear the number.";
  if (!textPhone.value && askedForText.value) return "Type the number they asked us to text.";
  return undefined;
});
const ready = computed(
  () => firstName.value.trim() !== "" && lastName.value.trim() !== "" && daysValid.value && daysOutlastDelay.value
    && mobileError.value === undefined,
);
const working = computed(
  () => checking.value || createApplicant.isPending.value || createInvite.isPending.value || sendAgain.isPending.value,
);

/**
 * The press: ask the board first, and add only when nobody matches (or the office says it is not them).
 * AS-4: "Add" (`only`) sends nothing; "Add and send now" sends what is chosen, which must be sendable.
 */
async function submit(only: boolean): Promise<void> {
  addOnly.value = only;
  if (!ready.value || (!only && partsRefusal.value !== null)) return;
  const fullName = `${firstName.value.trim()} ${lastName.value.trim()}`;
  checking.value = true;
  try {
    matches.value = await findApplicantMatches(fullName, email.value.trim() || null);
  } catch (e) {
    toast.error("Could not check the applicant board", e instanceof Error ? e.message : undefined);
    return;
  } finally {
    checking.value = false;
  }
  if (matches.value.length === 0) await addNew();
}

/** The existing record's own link, sent again (or a new application on it, if theirs is finished). */
async function inviteAgain(match: ApplicantMatch): Promise<void> {
  try {
    const result = await sendAgain.mutateAsync({ driverId: match.id });
    link.value = result.link;
    delivery.value = result.delivery;
    emit("created");
  } catch (e) {
    toast.error("Could not send the link again", e instanceof Error ? e.message : undefined);
  }
}

async function addNew(): Promise<void> {
  const fullName = `${firstName.value.trim()} ${lastName.value.trim()}`;

  let driverId: string;
  try {
    const applicant = await createApplicant.mutateAsync({
      first_name: firstName.value.trim(),
      last_name: lastName.value.trim(),
      email: email.value.trim() || null,
      phone: textPhone.value ?? null,
    });
    driverId = applicant.id;
  } catch (e) {
    toast.error("Could not add the applicant", e instanceof Error ? e.message : undefined);
    return;
  }

  // From here the applicant EXISTS. Every exit below has to account for them.
  emit("created");

  try {
    const sending = !addOnly.value;
    const result = await createInvite.mutateAsync({
      driverId,
      email: email.value.trim() || null,
      expiresInDays: overrideDays.value,
      // The number travels only under the attestation; `ready` has already required both or neither. Adding
      // only sends nothing, so there is no link to text — the number is still on their row, from above.
      ...(sending && textPhone.value && askedForText.value ? { textPhone: textPhone.value } : {}),
      // AS-4: `[]` = add only; the chosen first parts; or nothing, which is the full application (D-AS8).
      ...(addOnly.value ? { parts: [] } : sendMode.value === "parts" ? { parts: pickedParts.value } : {}),
    });
    if (!result.link) {
      added.value = { name: fullName, driverId };
      return;
    }
    link.value = result.link;
    delivery.value = result.delivery;
    text.value = result.text ?? null;
  } catch (e) {
    orphaned.value = { name: fullName, driverId };
    toast.error("The applicant was added, but the link was not created", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <SlideOver :open="open" size="lg" title="Add an applicant" @close="emit('close')">
    <div class="space-y-6">
      <p class="text-sm text-ink-muted">
        Add them to the applicant board. Send them their application now, or only the parts they still need
        to do — or send nothing yet and do the steps here in the office.
      </p>

      <template v-if="!link && !orphaned && !added">
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField v-slot="{ id }" label="First name">
            <BaseInput :id="id" v-model="firstName" autocomplete="off" />
          </FormField>
          <FormField v-slot="{ id }" label="Last name">
            <BaseInput :id="id" v-model="lastName" autocomplete="off" />
          </FormField>
        </div>
        <FormField
          v-slot="{ id }"
          label="Their email"
          hint="Optional — the link is emailed to this address. Leave it blank and you send the link yourself."
        >
          <BaseInput :id="id" v-model="email" type="email" placeholder="Optional" autocomplete="off" />
        </FormField>
        <!-- Q-AW55: the number and the attestation, together or not at all. -->
        <FormField
          v-slot="{ id }"
          label="Their mobile"
          hint="Optional — if they asked you to text them the link, type the number and tick the box. The text names the carrier and says how to stop."
          :error="mobileError"
        >
          <BaseInput :id="id" v-model="mobile" type="tel" inputmode="tel" placeholder="Optional" autocomplete="off" class="max-w-56" />
          <BaseCheckbox
            v-model="askedForText"
            class="mt-2"
            label="This person asked us to text them the link"
          />
        </FormField>
        <FormField
          v-slot="{ id }"
          label="Link stays open for (days)"
          :hint="carrierDays === null
            ? 'Optional — leave blank for the carrier\'s setting.'
            : `Optional — leave blank for the carrier's setting, ${carrierDays} days.`"
          :error="daysError"
        >
          <BaseInput
            :id="id"
            v-model="linkDays"
            type="number"
            min="1"
            :max="INVITE_TTL_DAYS_MAX"
            inputmode="numeric"
            :placeholder="carrierDays === null ? '' : String(carrierDays)"
            class="max-w-32"
          />
        </FormField>
        <!-- AS-4 (D-AS1, D-AS8): what "Add and send now" sends. "Add" ignores it and sends nothing. -->
        <div class="space-y-2" data-send-choice>
          <AppRadioGroup v-model="sendMode" legend="If you send now, send" :options="SEND_OPTIONS" />
          <ul v-if="sendMode === 'parts'" class="ml-6 space-y-2">
            <li v-for="p in FIRST_SEND_PARTS" :key="p" :data-part="p">
              <BaseCheckbox
                :model-value="pickedParts.includes(p)"
                :label="PART_LABELS[p]"
                @update:model-value="(v: boolean) => (pickedParts = v ? [...new Set([...pickedParts, p])] : pickedParts.filter((x) => x !== p))"
              />
            </li>
          </ul>
          <p v-if="partsRefusal && pickedParts.length > 0" class="text-sm text-ink-secondary" role="status">{{ partsRefusal }}</p>
        </div>
      </template>

      <!-- Q-AX6: the person may already be here. Their record, not a second one. -->
      <div v-if="!link && !orphaned && !added && matches?.length" class="space-y-3 rounded-surface bg-surface-muted p-3" role="status">
        <p class="text-xs font-medium text-ink-secondary">Already on the applicant board?</p>
        <ul class="space-y-2">
          <li v-for="m in matches" :key="m.id" class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-sm text-ink">
              {{ m.full_name }}<span v-if="m.email" class="text-ink-muted"> · {{ m.email }}</span>
              <span v-if="m.archived" class="text-ink-muted"> · archived</span>
            </span>
            <span class="flex gap-2">
              <BaseButton size="sm" variant="secondary" :to="`/recruitment/${m.id}`">Open their page</BaseButton>
              <BaseButton size="sm" variant="primary" :disabled="working" @click="inviteAgain(m)">
                Send them the link again
              </BaseButton>
            </span>
          </li>
        </ul>
        <p class="text-xs text-ink-muted">
          Sending it again keeps what they have already done. If this is a different person, add them anyway.
        </p>
        <BaseButton size="sm" variant="ghost" :disabled="working" @click="addNew">
          This is someone else — add them
        </BaseButton>
      </div>

      <ApplicationLinkOnce v-if="link" :link="link" :delivery="delivery" :text="text" open-here />

      <!-- AS-4 (D-AS1): added, nothing sent. Their page is where the office records what is done here and
           sends what is not. -->
      <div v-else-if="added" class="rounded-surface bg-surface-muted p-3" role="status" data-added>
        <p class="text-xs font-medium text-ink-secondary">Added — nothing was sent</p>
        <p class="mt-1 text-sm text-ink-secondary">
          {{ added.name }} is on the applicant board. Open their page to record what you have done in the
          office, such as permissions signed on paper, and to send them what they still need to do.
        </p>
        <div class="mt-3">
          <BaseButton size="sm" :to="`/recruitment/${added.driverId}`">Open {{ added.name }}</BaseButton>
        </div>
      </div>

      <!-- The halfway state, named rather than hidden. The applicant is on the board and their own
           Application card is where the link is minted, so the recovery is one click and is said. -->
      <div v-else-if="orphaned" class="rounded-surface bg-surface-muted p-3">
        <p class="text-xs font-medium text-ink-secondary">Half of this worked</p>
        <p class="mt-1 text-sm text-ink-secondary">
          {{ orphaned.name }} is on the applicant board, and no application link was created. Nothing
          is lost — open their page and create the link there.
        </p>
        <div class="mt-3">
          <BaseButton size="sm" :to="`/recruitment/${orphaned.driverId}`">
            Open {{ orphaned.name }}
          </BaseButton>
        </div>
      </div>

      <p v-if="!canInvite" class="text-sm text-ink-secondary">
        Your role can read the applicant board but not add to it.
      </p>
    </div>

    <template #footer>
      <BaseButton variant="ghost" :disabled="working" @click="emit('close')">
        {{ link || orphaned || added ? "Done" : "Cancel" }}
      </BaseButton>
      <template v-if="!link && !orphaned && !added && !matches?.length">
        <BaseButton variant="secondary" :disabled="!ready || working || !canInvite" data-add-only @click="submit(true)">
          {{ working && addOnly ? "Adding…" : "Add" }}
        </BaseButton>
        <BaseButton
          variant="primary"
          :disabled="!ready || partsRefusal !== null || working || !canInvite"
          data-add-and-send
          @click="submit(false)"
        >
          {{ working && !addOnly ? "Sending…" : "Add and send now" }}
        </BaseButton>
      </template>
    </template>
  </SlideOver>
</template>
