<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  DRIVER_TYPE_LABELS,
  driverEmailProblem,
  driverEmailProblemText,
  usd2,
  type DriverDetail,
  type DriverType,
} from "@silvicom/shared";
import { AppButton as BaseButton, AppCard as BaseCard, FactList, type Fact } from "@silvicom/ui";
import { formatDate, formatPhone } from "@/lib/format";
import SharedLoginSwitch from "./SharedLoginSwitch.vue";
import DriverContactConsent from "./DriverContactConsent.vue";
import DriverEmailValue from "./DriverEmailValue.vue";

/**
 * The driver page's Overview tab: the record, read first (DRIVER-PAGE-REDESIGN-PLAN D-DP6, DP5).
 *
 * Four read-only cards — Contact, Employment, Licence & medical, App — two to a row from `lg`. Every
 * value a reader comes here to FIND (an emergency contact, a licence number, a hire date) was either
 * an empty input in the inline form or on no screen at all; now each is a fact, and every change is
 * one Edit driver drawer (`DriverEditDrawer`), opened from any card's Edit. A card says "—" for a
 * value the record does not hold, never an empty box that reads as "type it here".
 *
 * Pay shows only to a reader who may manage the roster (Q-DP4 (a), owner 2026-12-05): a dispatcher
 * and a recruiter open this page daily, and a driver's rate is not their business. The date of birth is
 * masked behind a Show (Q-DP5 (a)): it is on the record this reader opened, so hiding it entirely
 * would protect nothing, but it should not sit on a screen somebody walks past.
 */
const props = defineProps<{ driver: DriverDetail; canEdit: boolean; canSeePay: boolean }>();
const emit = defineEmits<{ edit: [] }>();

const dobShown = ref(false);
watch(() => props.driver.id, () => (dobShown.value = false));

const dash = (v: string | null | undefined) => (v && v.trim() ? v : null);
const join = (parts: (string | null | undefined)[], sep = " · ") => parts.filter((p) => p && p.trim()).join(sep) || null;

const contact = computed<Fact[]>(() => {
  const d = props.driver;
  const place = join([d.city, join([d.state, d.postal_code], " ")], ", ");
  return [
    { label: "Phone", value: d.phone ? formatPhone(d.phone) : null },
    { label: "Alternate phone", value: d.phone_alt ? formatPhone(d.phone_alt) : null },
    { key: "email", label: "Email", value: dash(d.email) },
    { label: "Address", value: join([d.address_line1, d.address_line2, place], ", ") },
    {
      label: "Emergency contact",
      value: join([d.emergency_contact_name, d.emergency_contact_relation, d.emergency_contact_phone ? formatPhone(d.emergency_contact_phone) : null]),
    },
  ];
});

/** The rate means something different per pay type, so it is said in the type's own unit. */
function payLine(d: DriverDetail): string | null {
  if (d.pay_rate == null) return d.pay_type ?? null;
  switch (d.pay_type) {
    case "mileage": return `${usd2(d.pay_rate)} a mile`;
    case "hourly": return `${usd2(d.pay_rate)} an hour`;
    case "percentage": return `${d.pay_rate}% of the load`;
    case "salary": return `${usd2(d.pay_rate)} salary`;
    default: return usd2(d.pay_rate);
  }
}

const employment = computed<Fact[]>(() => {
  const d = props.driver;
  return [
    { label: "Employee ID", value: dash(d.employee_id) },
    { label: "Type", value: d.driver_type ? (DRIVER_TYPE_LABELS[d.driver_type as DriverType] ?? d.driver_type) : null },
    { label: "Hired", value: d.hire_date ? formatDate(d.hire_date) : null },
    ...(d.termination_date ? [{ label: "Left", value: formatDate(d.termination_date) }] : []),
    ...(props.canSeePay
      ? [
          { label: "Pay", value: payLine(d) },
          { label: "Per diem", value: d.per_diem == null ? null : d.per_diem ? "Yes" : "No" },
          { label: "Settlement company", value: dash(d.settlement_company) },
        ]
      : []),
  ];
});

const licence = computed<Fact[]>(() => {
  const d = props.driver;
  return [
    { label: "CDL number", value: dash(d.cdl_number) },
    { label: "CDL", value: join([d.cdl_class ? `Class ${d.cdl_class}` : null, d.cdl_state]) },
    { label: "Issued", value: d.cdl_issued_at ? formatDate(d.cdl_issued_at) : null },
    { label: "Expires", value: d.cdl_expires_at ? formatDate(d.cdl_expires_at) : null },
    { label: "Restrictions", value: dash(d.cdl_restrictions) },
    { label: "Medical card expires", value: d.medical_card_expires_at ? formatDate(d.medical_card_expires_at) : null },
    { label: "Medical examiner", value: join([d.medical_examiner_name, d.medical_registry_number ? `Registry ${d.medical_registry_number}` : null]) },
    { key: "dob", label: "Date of birth", value: d.date_of_birth ? formatDate(d.date_of_birth) : null },
  ];
});

/**
 * What a driving-record lookup still lacks (PSP-PLAN.md P0) — the sentence `ScreeningIdentityCard`
 * said on the File tab until DP5. It lives on THIS card because this is where it is fixed: the date
 * of birth is in the Edit driver drawer, and the licence in McLeod (plan §9, deviation from D-DP7's
 * "a Needs attention item", whose link opens the file — the wrong place to fix either).
 */
const screeningGaps = computed(() => {
  const d = props.driver;
  return [!d.date_of_birth && "date of birth", !d.cdl_number && "licence number", !d.cdl_state && "licence state"].filter(
    (g): g is string => Boolean(g),
  );
});
/**
 * An email McLeod cut off at its 28 characters (D-ORC115), said on the card that shows it, as the
 * licence card says what screening lacks. The shared rule decides; a missing email is not said here —
 * the "—" already says it, and the Drivers list's Email filter is where the office finds them all.
 */
const emailCutOff = computed(() => {
  const p = driverEmailProblem(props.driver.email, props.driver.email_source);
  return p && p.kind !== "missing" ? driverEmailProblemText(p) : null;
});
const maskedDob = computed(() => (props.driver.date_of_birth ? `••/••/${props.driver.date_of_birth.slice(0, 4)}` : null));
</script>

<template>
  <div class="grid grid-cols-1 gap-6 lg:grid-cols-2" data-test="driver-overview">
    <BaseCard v-for="card in [
      { key: 'contact', title: 'Contact', facts: contact },
      { key: 'employment', title: 'Employment', facts: employment },
      { key: 'licence', title: 'Licence & medical', facts: licence },
    ]" :key="card.key" :data-test="`overview-${card.key}`">
      <div class="mb-4 flex items-baseline justify-between gap-3">
        <h2 class="text-sm font-semibold text-ink">{{ card.title }}</h2>
        <BaseButton v-if="canEdit" variant="link" size="sm" :aria-label="`Edit the driver's ${card.title.toLowerCase()}`" @click="emit('edit')">
          Edit
        </BaseButton>
      </div>
      <FactList :facts="card.facts" :columns="2">
        <template #value-email>
          <DriverEmailValue :driver="driver" />
        </template>
        <template #value-dob="{ fact }">
          <span v-if="fact.value == null" class="font-normal text-ink-tertiary">—</span>
          <span v-else class="inline-flex items-baseline gap-2">
            <span class="tabular-nums">{{ dobShown ? fact.value : maskedDob }}</span>
            <BaseButton variant="link" size="sm" @click="dobShown = !dobShown">{{ dobShown ? "Hide" : "Show" }}</BaseButton>
          </span>
        </template>
      </FactList>
      <p v-if="card.key === 'contact' && emailCutOff" class="mt-4 text-sm text-warning-700" data-test="driver-email-problem">
        {{ emailCutOff }} Fix it with Edit before a consent form or papers go to it.
      </p>
      <p v-if="card.key === 'licence' && screeningGaps.length" class="mt-4 text-sm text-warning-700" data-test="screening-gaps">
        A driving-record lookup matches on last name, licence number, licence state and date of birth. This
        driver has no {{ screeningGaps.join(", ") }}, so they cannot be screened yet.
      </p>
    </BaseCard>

    <!-- The app and the desk: two switches that save on their own, each a fleet act (Q-WD17, ORC-CN0). The
         whole row, because the consent's four actions stack into a column at half width (browser pass
         2026-12-05, 1440 px). -->
    <BaseCard class="lg:col-span-2" data-test="overview-app">
      <h2 class="mb-2 text-sm font-semibold text-ink">App and messages</h2>
      <SharedLoginSwitch :driver="driver" />
      <DriverContactConsent class="mt-4" :driver="driver" />
    </BaseCard>
  </div>
</template>
