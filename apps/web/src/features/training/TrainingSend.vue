<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { DRIVER_TEXT_CONSENT, driverTextVerbalScript, matchesRecordSearch, type TrainingSendOutcome } from "@silvicom/shared";
import { AppBadge, AppButton, AppCallout, AppCard as BaseCard, AppCheckbox, AppDateField, AppFormField, AppInput, AppRadioGroup, AppSelect, DataTable, DataWorkspace, FilterBar, TablePagination, useQueryState, type DataTableColumn } from "@silvicom/ui";
import { useDriversQuery } from "@/composables/useDrivers";
import { useToastStore } from "@/stores/toast";
import { formatDateTime, formatPhone } from "@/lib/format";
import { useOrgTimezone } from "@/composables/useOrgTimezone";
import { useSendTraining, useSendTrainingToPhone, useTrainingCatalogue, useTrainingReach } from "./useTraining";
import { publishedVersion, reachLabel, sendResultLine } from "./trainingRows";

/**
 * Safety › Training › Send to drivers (§8.1, D-TR3, D-TR11). The office picks drivers from the roster
 * and a course, and the API decides how each is reached: a text only where a number and a consent
 * cover it, else email, else the office copies the link and sends it itself.
 *
 * Who may be texted (D-TR19, Q-TR9 (a)): an applicant on their own number and consent; a hired driver,
 * or a person by phone number (0663), on the driver-operations number once the office confirms they
 * agreed (`DRIVER_TEXT_CONSENT`). The box appears only when a text waits on it — the API's
 * `smsIfAgreed` for a picked driver, or any phone number — and a STOP the person sent outranks it.
 */
defineProps<{ canManage: boolean }>();
const toast = useToastStore();
const { zone } = useOrgTimezone();
const at = (iso: string) => formatDateTime(iso, "—", zone.value);

const drivers = useDriversQuery();
const PAGE_SIZE = 50;
const qs = useQueryState();
const search = qs.param("search");
const page = qs.page();
watch(search, () => (page.value = 1));
const active = computed(() => (drivers.data.value ?? []).filter((d) => !d.archived_at));
const rows = computed(() =>
  active.value.filter((d) => matchesRecordSearch(search.value, { names: [d.full_name], ids: [d.employee_id], phones: [d.phone] })),
);
const pageRows = computed(() => rows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
const selected = ref(new Set<string>());
const picked = computed(() => [...selected.value]);
const reach = useTrainingReach(picked);

const catalogue = useTrainingCatalogue();
const courses = computed(() => (catalogue.data.value ?? []).filter((c) => !c.retiredAt && c.lessons.some((l) => !l.retiredAt && publishedVersion(l))));
const courseId = ref("");
watch(courses, (cs) => {
  if (!courseId.value && cs[0]) courseId.value = cs[0].id;
}, { immediate: true });
const course = computed(() => courses.value.find((c) => c.id === courseId.value) ?? null);
const films = computed(() => (course.value?.lessons ?? []).filter((l) => !l.retiredAt && publishedVersion(l)));
const whole = ref(true);
const chosen = ref(new Set<string>());
watch(courseId, () => {
  whole.value = true;
  chosen.value = new Set();
});
const dueOn = ref<string | null>(null);

// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const columns: DataTableColumn[] = [
  { key: "full_name", label: "Driver", card: "title" },
  { key: "phone", label: "Phone", card: "sentence" },
  { key: "reach", label: "Can we text?", card: "sentence" },
];

const TO_OPTIONS = [
  { value: "drivers", label: "Drivers I pick in the list" },
  { value: "phone", label: "A phone number", description: "Someone not on the driver list. We text them if they agreed; otherwise you get the link to send." },
];
const to = ref<"drivers" | "phone">("drivers");
const phoneName = ref("");
const phoneNumber = ref("");
/** The office's word that the person agreed to texts (D-TR19). Asked again for every send: never remembered. */
const textsAgreed = ref(false);
watch(to, () => (textsAgreed.value = false));
/** The office says its own company's name: the session holds no org name, so the script leaves a blank for it. */
const verbalScript = driverTextVerbalScript("", typeof window === "undefined" ? "" : window.location.host);
const askAgreement = computed(() => to.value === "phone" || picked.value.some((id) => reach.data.value?.[id]?.smsIfAgreed));

const send = useSendTraining();
const sendToPhone = useSendTrainingToPhone();
const sent = ref<Array<TrainingSendOutcome & { name: string }>>([]);
const pending = computed(() => send.isPending.value || sendToPhone.isPending.value);
const filmsReady = computed(() => !!course.value && (whole.value || chosen.value.size > 0));
const canSend = computed(
  () => filmsReady.value && !pending.value && (to.value === "phone" ? !!phoneName.value.trim() && !!phoneNumber.value.trim() : picked.value.length > 0),
);
async function doSend() {
  if (!canSend.value || !course.value) return;
  if (to.value === "phone") return doSendToPhone();
  try {
    const out = await send.mutateAsync({
      driverIds: picked.value,
      courseId: course.value.id,
      lessonIds: whole.value ? null : [...chosen.value],
      dueOn: dueOn.value,
      textsAgreed: askAgreement.value && textsAgreed.value,
    });
    const names = new Map(active.value.map((d) => [d.id, d.full_name]));
    sent.value = out.map((o) => ({ ...o, name: (o.driverId && names.get(o.driverId)) || "Driver" }));
    selected.value = new Set();
    textsAgreed.value = false;
    const failed = out.filter((o) => !o.ok).length;
    if (failed) toast.warning(`Sent to ${out.length - failed} of ${out.length}`, "See below for who did not get it.");
    else toast.success(`Training sent to ${out.length} ${out.length === 1 ? "driver" : "drivers"}`);
  } catch (e) {
    toast.error("Training not sent", e instanceof Error ? e.message : undefined);
  }
}
async function doSendToPhone() {
  if (!course.value) return;
  const name = phoneName.value.trim();
  try {
    const out = await sendToPhone.mutateAsync({
      name,
      phone: phoneNumber.value,
      courseId: course.value.id,
      lessonIds: whole.value ? null : [...chosen.value],
      dueOn: dueOn.value,
      textsAgreed: textsAgreed.value,
    });
    sent.value = [{ ...out, name: `${name} · ${formatPhone(phoneNumber.value)}` }];
    phoneName.value = "";
    phoneNumber.value = "";
    textsAgreed.value = false;
    if (out.via === "sms") toast.success(`Training texted to ${name}`);
    else if (out.via === "held") toast.success(`Text to ${name} waits for texting hours`, sendResultLine(out, at));
    else toast.success(`Link made for ${name}`, out.detail ?? "Copy it below and send it from your phone.");
  } catch (e) {
    toast.error("Link not made", e instanceof Error ? e.message : undefined);
  }
}
async function copy(link: string) {
  await navigator.clipboard.writeText(link);
  toast.success("Link copied");
}
</script>

<template>
  <div class="space-y-6">
    <AppCallout tone="info" data-test="send-texting-note">
      We text a driver only after they agree. Read them the script on the right first, then tick that they agreed when you send. Anyone who replies STOP is not texted
      again. If we cannot text someone, the link goes by email, or you copy it and send it yourself.
    </AppCallout>

    <section v-if="sent.length" class="space-y-2" aria-labelledby="send-results" data-test="send-results">
      <h2 id="send-results" class="text-sm font-semibold text-ink">Just sent</h2>
      <ul class="divide-y divide-edge-subtle rounded-surface ring-1 ring-inset ring-edge">
        <li v-for="s in sent" :key="s.assignmentId" class="flex flex-wrap items-center justify-between gap-3 px-3 py-2 text-sm">
          <span class="min-w-0">
            <span class="font-medium text-ink">{{ s.name }}</span>
            <span class="block text-xs text-ink-tertiary" :data-test="`send-result-${s.driverId ?? s.assignmentId}`">{{ sendResultLine(s, at) }}</span>
          </span>
          <span v-if="s.link" class="flex items-center gap-2">
            <code class="max-w-xs truncate font-mono text-xs text-ink-secondary">{{ s.link }}</code>
            <AppButton size="sm" :data-test="`send-copy-${s.driverId ?? s.assignmentId}`" @click="copy(s.link)">Copy link</AppButton>
          </span>
          <AppBadge v-else-if="s.via === 'held'" tone="info">Waiting</AppBadge>
          <AppBadge v-else :tone="s.ok ? 'success' : 'danger'">{{ s.ok ? "Sent" : "Not sent" }}</AppBadge>
        </li>
      </ul>
      <p class="text-xs text-ink-tertiary">A copied link opens only this person's training. Send it to them yourself, by text from your own phone or by message.</p>
    </section>

    <div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
      <DataWorkspace>
        <FilterBar v-model:search="search" embedded search-placeholder="Search name, phone or employee number…" :count="rows.length" count-label="drivers" :active-count="search.trim() ? 1 : 0" @clear-all="qs.set({ search: undefined })" />
        <DataTable
          v-model:selected="selected"
          :columns="columns"
          :rows="pageRows"
          embedded
          row-key="id"
          :selectable="canManage"
          :loading="drivers.isLoading.value"
          :error="drivers.isError.value ? 'Could not load the drivers.' : null"
          :retrying="drivers.isFetching.value"
          @retry="drivers.refetch()"
        >
          <template #empty><p>No driver matches.</p></template>
          <template #cell-full_name="{ value }"><span class="font-medium text-ink">{{ value }}</span></template>
          <template #cell-phone="{ value }"><span class="text-ink-secondary">{{ value ? formatPhone(value) : "—" }}</span></template>
          <template #cell-reach="{ row }">
            <template v-if="selected.has(row.id)">
              <span class="block text-ink">{{ reachLabel(reach.data.value?.[row.id], textsAgreed).label }}</span>
              <span v-if="reachLabel(reach.data.value?.[row.id], textsAgreed).detail" class="block text-xs text-ink-tertiary">{{ reachLabel(reach.data.value?.[row.id], textsAgreed).detail }}</span>
            </template>
            <span v-else class="text-ink-tertiary">Pick to check</span>
          </template>
          <template #footer>
            <TablePagination :page="page" :page-size="PAGE_SIZE" :total="rows.length" :loading="drivers.isFetching.value" @update:page="page = $event" />
          </template>
        </DataTable>
      </DataWorkspace>

      <BaseCard v-if="canManage" class="space-y-4 self-start">
        <h2 class="text-sm font-semibold text-ink">Send training</h2>
        <p v-if="!courses.length" class="text-sm text-ink-secondary">No course has a published video yet. Publish one under Videos first.</p>
        <template v-else>
          <AppRadioGroup v-model="to" legend="Send to" :options="TO_OPTIONS" data-test="send-to" />
          <template v-if="to === 'phone'">
            <AppFormField v-slot="{ id }" label="Name" required>
              <AppInput :id="id" v-model="phoneName" autocomplete="off" maxlength="120" data-test="send-phone-name" />
            </AppFormField>
            <AppFormField v-slot="{ id }" label="Phone number" required hint="A US or Canada number with its area code.">
              <AppInput :id="id" v-model="phoneNumber" type="tel" inputmode="tel" autocomplete="off" data-test="send-phone-number" />
            </AppFormField>
          </template>
          <AppFormField v-slot="{ id }" label="Course" required>
            <AppSelect :id="id" v-model="courseId" :options="courses.map((c) => ({ value: c.id, label: c.title }))" data-test="send-course" />
          </AppFormField>
          <fieldset class="space-y-2">
            <legend class="text-sm font-medium text-ink">What to watch</legend>
            <AppCheckbox v-model="whole" :label="`The whole course (${films.length} ${films.length === 1 ? 'video' : 'videos'})`" data-test="send-whole" />
            <div v-if="!whole" class="space-y-1 pl-6">
              <p class="text-xs text-ink-tertiary">Or pick single videos, for retraining after an event.</p>
              <AppCheckbox
                v-for="f in films"
                :key="f.id"
                :model-value="chosen.has(f.id)"
                :label="f.title"
                @update:model-value="(v: boolean) => { const n = new Set(chosen); v ? n.add(f.id) : n.delete(f.id); chosen = n; }"
              />
            </div>
          </fieldset>
          <AppFormField v-slot="{ id }" label="Finish by" hint="Optional. Shown to the driver, and late ones are marked on Progress.">
            <AppDateField :id="id" v-model="dueOn" data-test="send-due" />
          </AppFormField>
          <div v-if="askAgreement" class="space-y-1" data-test="send-agreed">
            <!-- The script the toll-free filing quotes (driverTexts.ts): read out before the box is ticked. -->
            <p class="text-xs font-medium text-ink">Read this to them first, word for word:</p>
            <p class="rounded-surface bg-surface-muted p-3 text-sm text-ink" data-test="send-script">{{ verbalScript }}</p>
            <AppCheckbox v-model="textsAgreed" :label="to === 'phone' ? 'They agreed to get our texts' : 'The drivers picked agreed to get our texts'" />
            <p class="pl-6 text-xs text-ink-tertiary">{{ DRIVER_TEXT_CONSENT.text }} Without this, the link goes by email or you copy it.</p>
          </div>
          <p v-if="to === 'drivers'" class="text-sm text-ink-secondary" data-test="send-summary">
            {{ picked.length ? `${picked.length} ${picked.length === 1 ? "driver" : "drivers"} picked.` : "No driver picked." }}
          </p>
          <AppButton variant="primary" class="w-full" :disabled="!canSend" data-test="send-go" @click="doSend">
            {{ pending ? "Sending…" : to === "phone" && !textsAgreed ? "Make the link" : "Send" }}
          </AppButton>
        </template>
      </BaseCard>
    </div>
  </div>
</template>
