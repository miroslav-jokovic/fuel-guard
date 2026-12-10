<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { dispatchHoldNotice, DRIVER_TYPE_LABELS, type DriverType } from "@silvicom/shared";
import StatusBadge from "@/components/StatusBadge.vue";
import { AppButton as BaseButton, AppCallout, AppCard as BaseCard, AppTabs, type TabItem, FactList, type Fact, QueryState, isNotFound } from "@silvicom/ui";
import {
  DRIVER_PAGE_SECTIONS,
  relocatedSectionPath,
  resolveDriverSection,
  type DriverSection,
} from "./driverSections";
import PageHeader from "@/components/ui/PageHeader.vue";
import PhoneContact from "@/components/PhoneContact.vue";
import NotesButton from "@/components/notes/NotesButton.vue";
import HomeTimeButton from "@/components/homeTime/HomeTimeButton.vue";
import NotesDrawer from "@/components/notes/NotesDrawer.vue";
import ExportButton from "@/components/ExportButton.vue";
import QualificationSection from "@/features/compliance/QualificationSection.vue";
import DriverAttentionCard from "@/features/compliance/DriverAttentionCard.vue";
import SevenDayStatementSection from "@/features/roster/SevenDayStatementSection.vue";
import DriverOverview from "@/features/roster/DriverOverview.vue";
import DriverEditDrawer from "@/features/roster/DriverEditDrawer.vue";
import DriverFuelSection from "@/features/roster/DriverFuelSection.vue";
import HolderEquipmentCard from "@/features/inventory/HolderEquipmentCard.vue";
import ChatAboutCard from "@/features/chat/ChatAboutCard.vue";
import { useDriverQuery } from "@/composables/useDrivers";
import { useDispatchHoldQuery } from "@/composables/useCompliance";
import { displayPersonName, formatDate } from "@/lib/format";
import { useRequestBinder } from "@/composables/useDqExports";
import { useToastStore } from "@/stores/toast";
import { useSessionStore } from "@/stores/session";

const route = useRoute();
const session = useSessionStore();
const router = useRouter();
const id = computed(() => String(route.params.id ?? ""));

/**
 * One driver, one page (DQF plan D1): the qualification file stops being a separate destination and
 * becomes a section here, beside the fuel history it was always one click away from needing. The
 * section rides the `?section=` query so /compliance/:id can REDIRECT here without breaking a
 * bookmark or a binder deep link (D2).
 *
 * ── THE EMPLOYMENT TAB WAS FOUR REGULATIONS UNDER ONE NOUN (U6, D-UI7) ────────────────────────
 * It stacked `ApplicationInviteCard` + `EmploymentHistorySection` + `EmployerInquirySection` +
 * `PspRecordsSection` on one scroll — roughly a thousand lines of UI spanning §391.21's application,
 * §391.21(b)(10)'s history, §391.23's investigation and a PSP vendor ledger, under a tab labelled
 * "Employment". Each placement was individually argued and sound pairwise; nobody scoped the sum.
 *
 * The cut is BY WHO DOES THE WORK, not by which paragraph names it:
 *   • Application — the recruiter's act of asking.
 *   • Employment  — the §391.21(b)(10) record and the §391.23 investigation OF that record. One job,
 *                   correctly adjacent, and the only pair that was always meant to be together.
 *   • Screening   — a vendor ledger, which is not employment at all.
 *
 * ⚠ `employment` KEEPS ITS VALUE and keeps meaning the history, so every existing `?section=`
 * deep link still resolves and no redirect is needed. What moved is the INTENT of two links that
 * said "employment" when they meant "where the invitation is minted" — `RecruitmentPage`'s row
 * click and `InviteApplicantDrawer`'s recovery button now say `application`. `InquiryQueuePage`
 * meant the history all along and is untouched.
 */
type Section = DriverSection;
/**
 * Fuel is a tab only for a reader who may read fuel: a recruiter holds roster `view` (so opens a
 * driver) without `fuel`. Until migration 0416 refused that read at the database (audit 2026-10-03
 * finding 1) this page queried the fills for every role; the tab is not drawn, so its component is
 * never mounted and no request leaves — and `?section=fuel` from such a reader lands on Overview.
 */
const canSeeFuel = computed(() => session.canView("fuel"));
const SECTIONS = computed<TabItem[]>(() =>
  DRIVER_PAGE_SECTIONS.filter((s) => s.value !== "fuel" || canSeeFuel.value).map((s) => ({ value: s.value, label: s.label })),
);
const section = computed<Section>(() => {
  const s = resolveDriverSection(route.query.section);
  return s === "fuel" && !canSeeFuel.value ? "profile" : s;
});

/**
 * The three sections whose content left for the recruitment surface at R7 (D-ROS6).
 *
 * They still RESOLVE — `?section=` is a public surface and those values are in bookmarks and binder
 * references — so the page redirects rather than 404s or silently shows something else. `replace`,
 * not `push`: an old link should not leave a dead entry in the reader's history for them to press
 * Back into.
 */
watch(
  [section, id],
  ([s, driverId]: [DriverSection, string]) => {
    const moved = driverId ? relocatedSectionPath(s, driverId) : null;
    if (moved) void router.replace(moved);
  },
  { immediate: true },
);
/**
 * `?section=` is a TAB again (DRIVER-PAGE-REDESIGN-PLAN D-DP2, owner 2026-12-05) — Overview · File ·
 * Fuel, one at a time, the truck page's pattern (owner ruling 2026-10-28, "one thing at a time, in a
 * tab").
 *
 * ── WHY R6b'S ONE SCROLL WENT ─────────────────────────────────────────────────────────────────
 * R6b (D-ROS5) made the tabs a jump-nav over one scroll, on the reasoning that what was left after R7
 * "fits on a page". It did not: the 16-row file came first, contact third, fuel after both, and the
 * strip LOOKED like tabs while switching nothing — the owner's "tabs are not separating data"
 * (2026-12-04). The vocabulary is untouched: `profile`, `qualification` and `fuel` keep their values
 * (only their LABELS changed, to Overview and File), so `/compliance/:id`, the binder's citations and
 * every bookmark still land on the right tab — `driverSections.test.ts` pins that.
 */
function setSection(s: Section): void {
  void router.replace({ query: { ...route.query, section: s === "profile" ? undefined : s } });
}

// The export action stays on the HOST header (D1's split): it belongs to the page, not the section.
// DE2b: the tablets this driver holds come from the shop's assets route (`maintenance: view`), which a
// recruiter on this page may not hold — so the card is the matrix's answer, not everybody's.
const canSeeEquipment = computed(() => session.canView("maintenance"));
/**
 * Who may edit this driver — the API's own answer, mirrored: `canWriteDriver` on the PATCH is roster
 * `manage` OR recruitment `manage` (a recruiter edits the applicant's row), while status and the
 * shared-login switch are roster `manage` alone (drivers.ts). Pay follows the roster grant too
 * (Q-DP4 (a)). Read from the session's section answers, never from a role name.
 */
const canEdit = computed(() => session.can("roster") || session.can("recruitment"));
const editOpen = ref(false);
const toast = useToastStore();
const requestBinder = useRequestBinder();
async function exportWholeFile(): Promise<void> {
  await requestBinder.mutateAsync({ driverIds: [id.value], asAt: null });
  // Where the ledger now lives (DQ-INTO-DRIVERS-PLAN DD2): the Drivers page's Audit binders panel.
  toast.success("Building the file", "It appears under Audit binders on the Drivers page shortly.");
}
/**
 * The full profile, through the roster API rather than a browser `select("*")`.
 *
 * Two reasons, and the second is the one that mattered here. `DriverDetail` is the shape the editable
 * section below needs — a raw select typed as `Driver` carries the columns but not the type, which is
 * how a page ends up casting. And R6a moved the driver WRITES onto this API; leaving the read on a
 * `select("*")` would mean the page asked for every column it does not render, including ones a
 * future migration might add.
 */
const driverQuery = useDriverQuery(id);
const driver = driverQuery.data;
/**
 * No such driver in this company (F21). The page used to read only `data`, so a missing driver was a
 * page of blank sections under "Driver" and a failed read was never said at all.
 */
const missing = computed(() => isNotFound(driverQuery.error.value));
// The dispatch door's own answer (MEDSTOP-PLAN §7A.15), so a Med-Stop hold shows here too — and only a
// testing-record reader is told it is Med-Stop's; everybody else reads "outstanding safety review".
const holdQ = useDispatchHoldQuery(id);
const holdNotice = computed(() => (holdQ.data.value ? dispatchHoldNotice(holdQ.data.value, formatDate) : null));

/**
 * The header and the facts card (DRIVER-PAGE-REDESIGN-PLAN D-DP3, D-DP4): who this is and how to reach
 * them, before anything else — the owner's brief, 2026-12-04: "missing phone number, email". Every
 * value is the driver record's own; the truck is the column the roster's "Current truck" shows (DP3).
 */
const title = computed(() => (driver.value ? displayPersonName(driver.value.full_name) : "Driver"));
const description = computed(() => {
  const d = driver.value;
  if (!d) return undefined;
  const type = d.driver_type ? (DRIVER_TYPE_LABELS[d.driver_type as DriverType] ?? null) : null;
  return [d.current_hos_vehicle ? `Truck ${d.current_hos_vehicle}` : null, type, d.hire_date ? `Hired ${formatDate(d.hire_date)}` : null]
    .filter(Boolean)
    .join(" · ") || undefined;
});
const expires = (date: string | null | undefined) => (date ? `Expires ${formatDate(date)}` : null);
const facts = computed<Fact[]>(() => {
  const d = driver.value;
  if (!d) return [];
  const cdl = [d.cdl_class ? `Class ${d.cdl_class}` : null, d.cdl_state].filter(Boolean).join(" · ");
  return [
    { key: "phone", label: "Phone", value: d.phone },
    { label: "Email", value: d.email },
    { label: "Truck", value: d.current_hos_vehicle },
    { key: "cdl", label: cdl ? `CDL · ${cdl}` : "CDL", value: expires(d.cdl_expires_at) },
    { label: "Medical card", value: expires(d.medical_card_expires_at) },
    { label: "Employee ID", value: d.employee_id },
  ];
});
</script>

<template>
  <div class="space-y-6">
    <PageHeader :title="title">
      <!-- The status beside what describes the driver, not among the buttons (browser pass 2026-12-05). -->
      <span v-if="driver" class="inline-flex flex-wrap items-center gap-2">
        <StatusBadge :status="driver.status" />
        <span v-if="description">{{ description }}</span>
      </span>
      <template #actions>
        <!-- The driver's notes (UNIT-NOTES-PLAN D-UN12): the drawer the roster's Notes cell opens. -->
        <NotesButton v-if="driver" kind="driver" :id="id" :label="driver.full_name" />
        <HomeTimeButton v-if="driver" :driver-id="id" />
        <BaseButton v-if="driver && canEdit" @click="editOpen = true">Edit driver</BaseButton>
      </template>
      <template v-if="session.can('roster') && !missing" #more>
        <!-- The §391.51 export, whichever tab is open. Its scope sentence is the page's title — the driver
             — so it is not printed again beside the button (the owner's "loose text", 2026-12-04); the
             binder itself still names the driver on every page (D-FUI15). -->
        <ExportButton
          :run="exportWholeFile"
          :scope="''"
          label="Export the file"
          busy-label="Building…"
          error-title="Could not start the export"
          :disabled="requestBinder.isPending.value"
        />
      </template>
    </PageHeader>

    <!-- The driver's own read: its loading line, its failure with a Retry, or the not-found answer
         that replaces the whole page (F21). Every section below has its own read and its own states. -->
    <QueryState
      :loading="driverQuery.isPending.value"
      :error="driverQuery.isError.value ? driverQuery.error.value : null"
      :retrying="driverQuery.isFetching.value"
      loading-text="Loading the driver…"
      error-text="Could not load the driver."
      not-found-text="That driver is not in this company."
      @retry="driverQuery.refetch()"
    />

    <template v-if="!missing && driver">
      <!-- §40.25(j) (0237). Above the tabs and outside every one, because it is not a fact about one part
           of this driver's file — it is a limit on what the driver may be given to do. ⚠ The admission
           reads the same to everybody who can open this page; a Med-Stop violation names its result and
           day only to a testing-record reader (`dispatchHoldNotice`). -->
      <AppCallout v-if="holdNotice" tone="warning">
        {{ holdNotice }}
      </AppCallout>

      <BaseCard data-test="driver-facts">
        <FactList :facts="facts" :columns="3">
          <template #value-phone>
            <!-- On a phone the number takes its line and the Call and Text buttons stand together under it —
                 beside it, a half-width column broke the number over three lines, then left Text alone on
                 a line of its own (browser passes 2026-12-05, 390 px). A desk shows the number only. -->
            <PhoneContact v-if="driver.phone" class="flex-wrap [&>a:first-child]:basis-full" :phone="driver.phone" :name="title" />
            <span v-else class="font-normal text-ink-tertiary">—</span>
          </template>
        </FactList>
      </BaseCard>

      <DriverAttentionCard :driver-id="id" @open-file="setSection('qualification')" />

      <AppTabs
        :model-value="section"
        :tabs="SECTIONS"
        label="Driver"
        id-prefix="driver"
        @update:model-value="setSection($event as Section)"
      />

      <div :id="`driver-panel-${section}`" role="tabpanel" :aria-labelledby="`driver-tab-${section}`" class="space-y-6">
        <QualificationSection v-if="section === 'qualification'" :driver-id="id" />

        <DriverFuelSection v-else-if="section === 'fuel'" :driver-id="id" />

        <template v-else>
          <!-- Read first, edit in ONE place (D-DP6): the cards are read-only and every Edit opens the drawer. -->
          <DriverOverview :driver="driver" :can-edit="canEdit" :can-see-pay="session.can('roster')" @edit="editOpen = true" />
          <!-- §395.8(j)(2) — a record about EMPLOYMENT, not about hiring (R7 left it here). -->
          <SevenDayStatementSection :driver-id="id" />
          <HolderEquipmentCard v-if="canSeeEquipment" :target="{ kind: 'driver', id, label: driver.full_name }" />
          <!-- CH11c: the viewer's own conversations about this driver, and Chat about this. -->
          <ChatAboutCard kind="driver" :record-id="id" :label="driver.full_name" />
        </template>
      </div>
    </template>
    <DriverEditDrawer v-if="driver" :open="editOpen" :driver="driver" :lifecycle="session.can('roster')" @close="editOpen = false" />
    <NotesDrawer />
  </div>
</template>
