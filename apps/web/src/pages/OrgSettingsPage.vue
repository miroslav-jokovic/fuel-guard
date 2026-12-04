<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import GatedLink from "@/components/GatedLink.vue";
import { ORG_CALL_LINES, orgProfileFormSchema, type OrgCallLineKey } from "@silvicom/shared";
import { useOrgSettingsQuery, useSaveOrgProfile } from "@/composables/useOrgSettings";
import { useToastStore } from "@/stores/toast";
import {
  AppButton as BaseButton,
  AppCard as BaseCard,
  AppCheckbox as BaseCheckbox,
  AppInput as BaseInput,
  AppFormField as FormField,
  QueryState,
} from "@silvicom/ui";
import PageHeader from "@/components/ui/PageHeader.vue";

const { data, isLoading, isError, error, isFetching, refetch } = useOrgSettingsQuery();
const save = useSaveOrgProfile();

const form = reactive({
  name: "",
  dotNumber: "",
  addressLine1: "",
  city: "",
  state: "",
  postalCode: "",
  // Q-LW7 (0709) and DF-8 (0712): every line drivers may call, keyed by `ORG_CALL_LINES`.
  phones: Object.fromEntries(ORG_CALL_LINES.map((l) => [l.key, ""])) as Record<OrgCallLineKey, string>,
  allowedDomains: "",
  open24_7: false,
  start: "05:00",
  end: "20:00",
  tz: "America/Chicago",
});

watch(
  data,
  (o) => {
    if (!o) return;
    form.name = o.name;
    form.dotNumber = o.dot_number ?? "";
    form.addressLine1 = o.address_line1 ?? "";
    form.city = o.city ?? "";
    form.state = o.state ?? "";
    form.postalCode = o.postal_code ?? "";
    for (const l of ORG_CALL_LINES) form.phones[l.key] = o[l.column] ?? "";
    form.allowedDomains = (o.allowed_domains ?? []).join(", ");
    const oStart = o.operating_hours?.start ?? "05:00";
    const oEnd = o.operating_hours?.end ?? "20:00";
    form.open24_7 = oStart === oEnd; // start === end is our "24/7" encoding
    form.start = form.open24_7 ? "05:00" : oStart; // keep sensible values behind the toggle
    form.end = form.open24_7 ? "20:00" : oEnd;
    form.tz = o.operating_hours?.tz ?? "America/Chicago";
  },
  { immediate: true },
);

const toast = useToastStore();
const fieldErr = ref<Record<string, string>>({});
/** What each line is for, in the office's words; a blank line shows drivers no call row (DF-8). */
const CALL_LINE_HINTS: Record<OrgCallLineKey, string> = {
  dispatch: "The number drivers call from the app when they need dispatch now, such as placards waiting for approval. Leave blank to show drivers no call button.",
  safety: "The number drivers call from the app for safety: an accident, an inspection, an injury. Leave blank to show drivers no safety row.",
  payroll: "The number drivers call from the app about pay. Leave blank to show drivers no payroll row.",
};
// The schema reports a bad entry at `allowed_domains.<index>`; the field is one input, so any of them.
const domainsError = computed(() =>
  Object.entries(fieldErr.value).find(([k]) => k.startsWith("allowed_domains"))?.[1],
);

async function onSave() {
  // Only this page's own columns (SP2) — Notifications saves its two on its own screen.
  const result = orgProfileFormSchema.safeParse({
    name: form.name,
    dot_number: form.dotNumber.trim(),
    address_line1: form.addressLine1.trim(),
    city: form.city.trim(),
    state: form.state.trim(),
    postal_code: form.postalCode.trim(),
    ...Object.fromEntries(ORG_CALL_LINES.map((l) => [l.formField, form.phones[l.key].trim()])),
    // Blank means no restriction, sent as [] (Q-SET4) — a stray trailing comma is not a domain.
    allowed_domains: form.allowedDomains
      .split(",")
      .map((d) => d.trim())
      .filter((d) => d !== ""),
    // 24/7 is encoded as start === end (the off-hours rule then never fires).
    operating_hours: form.open24_7
      ? { start: "00:00", end: "00:00", tz: form.tz }
      : { start: form.start, end: form.end, tz: form.tz },
  });
  if (!result.success) {
    const m: Record<string, string> = {};
    for (const i of result.error.issues) {
      const k = i.path.join(".");
      if (!m[k]) m[k] = i.message;
    }
    fieldErr.value = m;
    return;
  }
  fieldErr.value = {};
  try {
    await save.mutateAsync(result.data);
    toast.success("Settings saved");
  } catch (e) {
    toast.error("Could not save settings", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <div class="space-y-6">
    <PageHeader description="Manage organization identity, access domains, and operating hours." />
    <!-- The form waits for a failed read too (D-US5): before, a failed read drew an empty form that
         read as an organization with nothing on file, rather than as a read that failed. -->
    <QueryState
      :loading="isLoading"
      :error="isError ? error : null"
      :retrying="isFetching"
      loading-text="Loading the organization…"
      error-text="Could not load the organization's settings."
      @retry="refetch()"
    >
      <form class="space-y-6" @submit.prevent="onSave">
        <BaseCard as="section">
          <h3 class="text-sm font-semibold text-ink">Organization</h3>
          <FormField v-slot="{ id }" class="mt-4" label="Name" :error="fieldErr.name">
            <BaseInput :id="id" v-model="form.name" :invalid="Boolean(fieldErr.name)" />
          </FormField>

          <FormField
            v-slot="{ id }"
            class="mt-4"
            label="USDOT number"
            hint="Printed on driver qualification files exported for an audit."
            :error="fieldErr.dot_number"
          >
            <BaseInput
              :id="id"
              v-model="form.dotNumber"
              placeholder="e.g. 1234567"
              :invalid="Boolean(fieldErr.dot_number)"
            />
          </FormField>
          <FormField
            v-for="line in ORG_CALL_LINES"
            :key="line.key"
            v-slot="{ id }"
            class="mt-4"
            :label="`${line.label} line`"
            :hint="CALL_LINE_HINTS[line.key]"
            :error="fieldErr[line.formField]"
          >
            <BaseInput
              :id="id"
              v-model="form.phones[line.key]"
              type="tel"
              placeholder="e.g. (312) 555-0100"
              :invalid="Boolean(fieldErr[line.formField])"
            />
          </FormField>
          <FormField
            v-slot="{ id }"
            class="mt-4"
            label="Street address"
            hint="Printed on the §396.17 annual inspection report, and on the decal that goes on the vehicle — §396.17(c)(2) makes it how a roadside officer finds the report behind a sticker."
            :error="fieldErr.address_line1"
          >
            <BaseInput :id="id" v-model="form.addressLine1" placeholder="1301 Armitage Ave" :invalid="Boolean(fieldErr.address_line1)" />
          </FormField>
          <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField v-slot="{ id }" label="City" :error="fieldErr.city">
              <BaseInput :id="id" v-model="form.city" placeholder="Melrose Park" :invalid="Boolean(fieldErr.city)" />
            </FormField>
            <FormField v-slot="{ id }" label="State" :error="fieldErr.state">
              <BaseInput :id="id" v-model="form.state" placeholder="IL" :invalid="Boolean(fieldErr.state)" />
            </FormField>
            <FormField v-slot="{ id }" label="ZIP" :error="fieldErr.postal_code">
              <BaseInput :id="id" v-model="form.postalCode" placeholder="60160" :invalid="Boolean(fieldErr.postal_code)" />
            </FormField>
          </div>

          <FormField
            v-slot="{ id }"
            class="mt-4"
            label="Allowed email domains (comma-separated)"
            hint="Invitations to any other domain are refused — even ones already sent. Leave empty to allow any domain."
            :error="domainsError"
          >
            <BaseInput
              :id="id"
              v-model="form.allowedDomains"
              :invalid="Boolean(domainsError)"
              placeholder="silvicominc.com, example.com — leave blank to allow any domain"
            />
          </FormField>
        </BaseCard>

        <BaseCard as="section">
          <h3 class="text-sm font-semibold text-ink">Operating hours</h3>
          <p class="mt-1 text-xs text-ink-muted">
            Used by the off-hours anomaly rule. Turn on 24/7 if the fleet runs around the clock — the
            rule then never flags a fill for its time of day.
          </p>
          <div class="mt-4">
            <BaseCheckbox v-model="form.open24_7">Open 24/7 (no off-hours)</BaseCheckbox>
          </div>
          <div class="mt-4 grid grid-cols-3 gap-4" :class="form.open24_7 ? 'opacity-50' : ''">
            <FormField v-slot="{ id }" label="Start" :error="fieldErr['operating_hours.start']">
              <BaseInput
                :id="id"
                v-model="form.start"
                :disabled="form.open24_7"
                placeholder="05:00"
                :invalid="Boolean(fieldErr['operating_hours.start'])"
              />
            </FormField>
            <FormField v-slot="{ id }" label="End" :error="fieldErr['operating_hours.end']">
              <BaseInput
                :id="id"
                v-model="form.end"
                :disabled="form.open24_7"
                placeholder="20:00"
                :invalid="Boolean(fieldErr['operating_hours.end'])"
              />
            </FormField>
            <FormField v-slot="{ id }" label="Timezone">
              <BaseInput :id="id" v-model="form.tz" placeholder="America/Chicago" />
            </FormField>
          </div>
        </BaseCard>

        <p class="text-xs text-ink-muted">
          Looking for alert recipients? They now live in
          <!-- SP5: Organization and Notifications are separate screens since SP1, each turned on per role. -->
          <GatedLink to="/settings/notifications" class="font-medium text-link hover:text-link-hover"
            >Settings → Notifications</GatedLink
          >.
        </p>

        <div class="flex items-center gap-3">
          <BaseButton variant="primary" type="submit" :disabled="save.isPending.value">
            {{ save.isPending.value ? "Saving…" : "Save settings" }}
          </BaseButton>
        </div>
      </form>
    </QueryState>
  </div>
</template>
