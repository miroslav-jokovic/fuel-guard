<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import {
  dateOfBirthIssue,
  driverEmailProblem,
  driverEmailProblemText,
  driverInputSchema,
  wouldClaimFromTelematics,
  DRIVER_OFFICE_FIELDS,
  DRIVER_STATUSES,
  type DriverDetail,
  type DriverInput,
  type DriverOfficeField,
  type DriverUpdateRequest,
} from "@silvicom/shared";
import { AppCallout, AppDateField, AppSelect } from "@silvicom/ui";
import { AppInput as BaseInput } from "@silvicom/ui";
import { AppFormField as FormField } from "@silvicom/ui";
import { useOrgToday } from "@/composables/useOrgTimezone";

/** What the form reads off a driver: the roster's list row and the page's detail record both carry it. */
type Editable = { full_name: string; employee_id: string | null; phone: string | null; status: string; identity_source?: string | null };
const props = defineProps<{
  driver?: Editable | null;
  /**
   * The driver's full record, from the driver page's Edit driver drawer (DRIVER-PAGE-REDESIGN-PLAN
   * D-DP6). With it the form also edits the office's own fields and the date of birth — the two
   * editors DP5 retired (the page's inline contact form, `ScreeningIdentityCard`). Without it (the
   * roster's list row, which does not carry those columns) they are not drawn: a blank "Alternate
   * phone" over a driver who has one would read as "none on file", and a value typed into it would
   * overwrite one the reader never saw.
   */
  detail?: DriverDetail | null;
  /**
   * May this reader move the driver through their employment lifecycle? The API refuses `status` to
   * anybody without roster `manage` (drivers.ts, migration 0213) — a recruiter edits a driver but does
   * not end their employment — so the select is shown read-only rather than offered and refused.
   */
  lifecycle?: boolean;
}>();
/** `more` holds only what changed among the detail fields — an audit row per edit, not per field shown. */
const emit = defineEmits<{ submit: [input: DriverInput, more: DriverUpdateRequest | null] }>();

const form = reactive({
  full_name: props.driver?.full_name ?? "",
  employee_id: props.driver?.employee_id ?? "",
  phone: props.driver?.phone ?? "",
  status: props.driver?.status ?? "active",
});

const errors = ref<Record<string, string>>({});

/** Labels live here, next to the inputs; the LIST lives in shared, where its rule is checked. */
const OFFICE_LABELS: Record<DriverOfficeField, string> = {
  phone_alt: "Alternate phone",
  emergency_contact_name: "Emergency contact",
  emergency_contact_relation: "Relationship",
  emergency_contact_phone: "Emergency contact phone",
  eld_id: "ELD id",
};
const office = reactive<Record<string, string>>(
  Object.fromEntries(DRIVER_OFFICE_FIELDS.map((f) => [f, String(props.detail?.[f] ?? "")])),
);
const dob = ref(props.detail?.date_of_birth ?? "");

/**
 * The email (D-ORC114/115). McLeod writes it, so it is not one of DRIVER_OFFICE_FIELDS: saving a typed
 * address claims THAT FIELD from the sweep (`email_source = 'manual'`, resolveDriverUpdate's rule 4),
 * and clearing it hands it back. The hint says so only once the reader has changed it — the same
 * only-when-true rule as the telematics warning below. A domain cut short ("…@gmail.co") is refused by
 * the shared rule the API refuses it with, before the Save rather than as a 422 after it.
 */
const email = ref(props.detail?.email ?? "");
const emailChanged = computed(() => Boolean(props.detail) && email.value.trim() !== (props.detail?.email ?? ""));
const emailError = computed(() => {
  const p = email.value.trim() ? driverEmailProblem(email.value.trim(), "manual") : null;
  return p ? driverEmailProblemText(p) : null;
});
const emailHint = computed(() =>
  emailChanged.value
    ? email.value.trim()
      ? "Once saved, McLeod no longer changes this email."
      : "Cleared, McLeod fills it again on its next sweep."
    : undefined,
);
const orgToday = useOrgToday();
// In a computed, so it is the carrier's day once the zone loads (ScreeningIdentityCard's rule, moved).
const dobError = computed(() => (dob.value ? dateOfBirthIssue(dob.value, orgToday()) : null));

/**
 * The detail fields that changed, trimmed, a cleared one as null rather than "" — what the retired
 * inline form sent, so the audit log reads the same as before the move.
 */
function changedDetail(): DriverUpdateRequest | null {
  const d = props.detail;
  if (!d) return null;
  const patch: Record<string, string | null> = {};
  for (const f of DRIVER_OFFICE_FIELDS) {
    if ((office[f] ?? "") !== String(d[f] ?? "")) patch[f] = office[f]!.trim() || null;
  }
  if (dob.value !== (d.date_of_birth ?? "")) patch.date_of_birth = dob.value || null;
  if (emailChanged.value) patch.email = email.value.trim() || null;
  return Object.keys(patch).length ? (patch as DriverUpdateRequest) : null;
}

/**
 * What the reader is about to change — and therefore what this edit will MEAN (D-ROS4, R6a).
 *
 * ── WHY THIS WARNS BEFORE SAVE RATHER THAN REPORTING AFTER ──────────────────────────────────────
 * On a row telematics owns — 282 of 287 live drivers on 2026-08-31 — editing a name or a phone
 * claims the driver away from the sync PERMANENTLY. That is the decision D-ROS1 is built on, and it
 * is not recoverable by editing the field back: the row stays `manual` and stops being enriched.
 * Somebody fixing a spelling deserves to know that before they do it, not in a toast afterwards.
 *
 * `wouldClaimFromTelematics` is `@silvicom/shared`'s, and so is the identity-field list the server
 * uses — a second copy here would drift and the warning would stop matching what the save does.
 */
const changedFields = computed(() =>
  (["full_name", "employee_id", "phone", "status"] as const).filter(
    (f) => String(form[f] ?? "") !== String(props.driver?.[f] ?? ""),
  ),
);
const claimsFromTelematics = computed(
  () => Boolean(props.driver) && wouldClaimFromTelematics(changedFields.value, props.driver?.identity_source),
);

function onSubmit() {
  if (dobError.value || emailError.value) return;
  const result = driverInputSchema.safeParse({ ...form });
  if (!result.success) {
    const map: Record<string, string> = {};
    for (const issue of result.error.issues) {
      const key = issue.path[0];
      if (typeof key === "string" && !map[key]) map[key] = issue.message;
    }
    errors.value = map;
    return;
  }
  errors.value = {};
  emit("submit", result.data, changedDetail());
}
</script>

<template>
  <!-- D-US5b: the drawer's footer holds Cancel and Save (`form="driver-form"`), so Save stays on screen
       however long this form runs; this file owns the fields and the submit, not the buttons. -->
  <form id="driver-form" class="space-y-4" @submit.prevent="onSubmit">
    <!-- Stated where the eye already is, above Save, and only when it is actually true of THIS edit.
         A permanent warning on every synced driver would be wallpaper. -->
    <AppCallout v-if="claimsFromTelematics" tone="warning">
      Saving this claims {{ props.driver?.full_name }} from the
      {{ props.driver?.identity_source }} sync. Their name and phone stop updating from it, and that
      does not undo if you change the field back.
    </AppCallout>
    <FormField v-slot="{ id }" label="Full name" :error="errors.full_name">
      <BaseInput :id="id" v-model="form.full_name" :invalid="!!errors.full_name" />
    </FormField>
    <div class="grid grid-cols-2 gap-3">
      <FormField v-slot="{ id }" label="Employee ID">
        <BaseInput :id="id" v-model="form.employee_id" />
      </FormField>
      <FormField v-slot="{ id }" label="Phone">
        <BaseInput :id="id" v-model="form.phone" />
      </FormField>
    </div>
    <FormField label="Status">
      <AppSelect
        v-model="form.status"
        :disabled="lifecycle === false"
        :options="DRIVER_STATUSES.map((s) => ({ value: s, label: s }))"
      />
    </FormField>

    <template v-if="detail">
      <!-- The office's own fields: no sync writes them, so they save with no warning (D-ROS2). -->
      <section class="space-y-4 border-t border-edge-subtle pt-4" aria-labelledby="driver-form-contact">
        <h3 id="driver-form-contact" class="text-sm font-semibold text-ink">Contact</h3>
        <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <FormField v-slot="{ id }" class="sm:col-span-2" label="Email" :hint="emailHint" :error="emailError ?? undefined">
            <BaseInput :id="id" v-model="email" type="email" autocomplete="off" :invalid="Boolean(emailError)" data-test="driver-form-email" />
          </FormField>
          <FormField v-for="field in DRIVER_OFFICE_FIELDS" :key="field" v-slot="{ id }" :label="OFFICE_LABELS[field]">
            <BaseInput :id="id" v-model="office[field]" />
          </FormField>
        </div>
      </section>
      <!-- What a driving-record lookup matches on (PSP-PLAN.md P0); never written to the audit log by value. -->
      <section class="space-y-4 border-t border-edge-subtle pt-4" aria-labelledby="driver-form-screening">
        <h3 id="driver-form-screening" class="text-sm font-semibold text-ink">Screening</h3>
        <FormField v-slot="{ id }" label="Date of birth" :error="dobError ?? undefined">
          <AppDateField :id="id" v-model="dob" :invalid="Boolean(dobError)" />
        </FormField>
      </section>
    </template>
  </form>
</template>
