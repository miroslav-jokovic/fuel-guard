<script setup lang="ts">
import { computed } from "vue";
import { RouterLink } from "vue-router";
import type { Driver, DqRosterCell, DqRosterColumnKey, DriverConsentRosterRow, HomeTimePeriod } from "@silvicom/shared";
import { canManageDriverIdentity, driverAppAccess, driverEmailProblem, driverEmailProblemText, unitsByDriver } from "@silvicom/shared";
import {
  AppButton as BaseButton,
  DataTable,
  type DataTableColumn,
  TablePagination,
  type SortState,
} from "@silvicom/ui";
import { useSessionStore } from "@/stores/session";
import { useComplianceOverviewQuery } from "@/composables/useCompliance";
import { useVehiclesQuery } from "@/composables/useVehicles";
import KebabMenu from "@/components/KebabMenu.vue";
import FileCell from "@/components/files/FileCell.vue";
import StatusBadge from "@/components/StatusBadge.vue";
import HomeTimeBadge from "@/components/homeTime/HomeTimeBadge.vue";
import NotesCell from "@/components/notes/NotesCell.vue";
import { useUnitNoteSummary } from "@/components/notes/useUnitNotes";
import { useDriversQuery } from "@/composables/useDrivers";
import PhoneContact from "@/components/PhoneContact.vue";
import EmailText from "./EmailText.vue";
import DriverConsentCell from "./DriverConsentCell.vue";
import { formatDate } from "@/lib/format";
import { BADGE_BASE, appAccessBadge, dqExpiryBadge, hosStatusBadge, toneClass } from "@/lib/badges";

/**
 * The roster grid (D-ROS1: it reads and navigates; the record page writes).
 *
 * Extracted from `DriversPage.vue` at R2 because that page stood at 493 lines against a 500-line
 * budget and R4 adds four more columns to this table — the page had nowhere to put them. Under
 * D-ROS10 this is also the component the vehicle and trailer rosters are meant to reuse once they
 * have a catalogue of their own, so what lives here is the TABLE: columns, cells, row menu and the
 * lookups the cells need. Filtering, sorting and paging stay with the page, which owns the toolbar
 * that drives them.
 *
 * Rows arrive already filtered, sorted and sliced. This component owns no list state on purpose —
 * two places deciding which twenty rows are on screen is the class of bug the extraction is
 * supposed to remove, not introduce.
 */
const props = defineProps<{
  /** The current page of rows — already filtered, sorted and sliced by the page. */
  rows: Driver[];
  /** The columns the reader kept, from `useTableColumns` — never the whole catalogue. */
  columns: DataTableColumn[];
  loading: boolean;
  error: string | null;
  retrying: boolean;
  sort: SortState;
  emptyText: string;
  page: number;
  pageSize: number;
  /** Total rows behind the pagination, i.e. the filtered count, not `rows.length`. */
  total: number;
  /**
   * Row checkboxes for the audit binder (DQ-INTO-DRIVERS-PLAN DD2). The page turns them on only for a
   * reader who may build one, so a dispatcher's roster has no column of boxes that lead nowhere.
   */
  selectable?: boolean;
  selected?: Set<string>;
  /** Each driver's live home time, for a reader who may read it (D-HT24); absent for anybody else. */
  homeTimes?: ReadonlyMap<string, HomeTimePeriod>;
  /** The carrier's clock, for the home-time badge's day. */
  zone?: string;
  /**
   * The "Email to fix" filter is on (D-ORC116): each row's email goes under the NAME, the column that never
   * scrolls away, as home time does — the Email column itself sits past the fold at 1440 px.
   */
  showEmail?: boolean;
  /** Each driver's consent (ORC-CN4), for a reader in a consent section; absent for anybody else. */
  consent?: ReadonlyMap<string, DriverConsentRosterRow>;
}>();

const emit = defineEmits<{
  sort: [key: string];
  retry: [];
  "update:page": [page: number];
  edit: [driver: Driver];
  "manage-access": [driver: Driver];
  archive: [driver: Driver];
  restore: [driver: Driver];
  /** A thumbnail or "+N" opens ONE gallery, owned by the page (D-ROS8) — never a dialog per row. */
  "open-file": [driver: Driver, documentId?: string];
  /** A scan was dropped on the File cell: the page opens its upload dialog with it (DQ-FILE-COLUMN). */
  "upload-file": [driver: Driver, file: File];
  /** The File cell's outstanding control (DQ-INTO-DRIVERS-PLAN DD1): the page picks where it leads. */
  outstanding: [driver: Driver];
  "update:selected": [selected: Set<string>];
}>();

const session = useSessionStore();

// HOS badge lives in lib/badges.ts (D3); the "as of" tooltip stays here with its data.
function hosAgo(iso: string | null): string {
  if (!iso) return "";
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return mins < 1
    ? "as of just now"
    : mins < 60
      ? `as of ${mins} min ago`
      : `as of ${Math.round(mins / 60)}h ago`;
}

/** A present address the shared rule flags (D-ORC115); a missing one is the cell's dash, not a badge. */
const emailProblem = (d: Driver) => {
  const p = driverEmailProblem(d.email, d.email_source);
  return p && p.kind !== "missing" ? p : null;
};
const accessBadge = (d: Driver) => appAccessBadge(driverAppAccess(d.user_id, d.app_access_enabled));

/**
 * The File column (UNIT-FILES-PLAN UF4b, D-UF7): the roster answers "is this driver's file in order,
 * and what is on it" from the SAME overview rollup the qualification page renders — never a second
 * computation. The cell draws the papers; the state is the toolbar's File filter since the chip left the
 * cell (Q-UF11, 2026-10-21). Rows the overview does not return (EFS stubs, terminated) read as "—".
 *
 * ⚠ Indexed by driver id ONCE rather than `.find()` per row. The array form was O(rows × drivers)
 * every render, and R4 added three more columns reading this same rollup — which would have made a
 * 200-driver roster quadratic four times over.
 */
const overviewQ = useComplianceOverviewQuery();
const overviewByDriver = computed(
  () => new Map((overviewQ.data.value?.drivers ?? []).map((d) => [d.driver_id, d])),
);

/**
 * The three §391.51 expiry cells, off the same rollup the File cell reads (R4, D-ROS9).
 *
 * Indexed per driver per requirement ONCE. Three columns × 20 rows searching an array per render is
 * the defect R2 removed from the old qualification badge, and adding it back three times over would
 * have been a poor way to use the lesson.
 */
const requirementsByDriver = computed(() => {
  const byDriver = new Map<string, Map<string, DqRosterCell>>();
  for (const row of overviewQ.data.value?.drivers ?? []) {
    byDriver.set(row.driver_id, new Map((row.requirements ?? []).map((r) => [r.key, r])));
  }
  return byDriver;
});
const expiry = (driverId: string, key: DqRosterColumnKey) =>
  dqExpiryBadge(requirementsByDriver.value.get(driverId)?.get(key), formatDate);

/**
 * The trucks a driver sits in, either seat (`unitsByDriver`, HOME-TIME-VISIBILITY-PLAN D-HT22) — the
 * same map the page's search reads, so a unit this column shows is a unit the search finds. Until
 * 2026-11-23 it listed the first seat only, and a co-driver's row read "—" while he was in the truck.
 */
const { data: vehicles } = useVehiclesQuery();
const unitsOf = computed(() => unitsByDriver(vehicles.value ?? []));
const assignedUnits = (driverId: string) => unitsOf.value.get(driverId)?.join(", ") || "—";

/** The Notes column's counts (UNIT-NOTES-PLAN D-UN12), refreshed with the roster's own list (D-UN10). */
const notes = useUnitNoteSummary("driver", useDriversQuery().dataUpdatedAt);

</script>

<template>
  <DataTable
    embedded
    :columns="props.columns"
    :rows="props.rows"
    row-key="id"
    :loading="props.loading"
    :error="props.error"
    :retrying="props.retrying"
    :sort="props.sort"
    :empty-text="props.emptyText"
    :selectable="props.selectable"
    :selected="props.selected"
    @update:selected="emit('update:selected', $event)"
    @sort="emit('sort', $event)"
    @retry="emit('retry')"
  >
    <!-- Home time under the NAME (HOME-TIME-VISIBILITY-PLAN D-HT24), the one column that never scrolls
         away. It first sat beside the employment badge in Status — the last of fifteen columns, off the
         screen at 1440 px on staging 2026-11-23, so the roster "showed" it to nobody. Opens the period. -->
    <!-- The name opens the driver's page, as the unit number does on Vehicles and Trailers. Until
         2026-12-06 it was plain text and the list had no way into a driver's page at all — only the
         expiry dates linked, and only to the File tab (owner, after the DRIVER-PAGE-REDESIGN ship). -->
    <template #cell-full_name="{ row }">
      <RouterLink :to="`/drivers/${row.id}`" class="font-medium text-link hover:text-link-hover" data-test="roster-driver-link">{{ row.full_name }}</RouterLink>
      <HomeTimeBadge v-if="zone && homeTimes?.get(row.id)" :period="homeTimes.get(row.id)!" :zone="zone" class="mt-0.5" />
      <div v-if="showEmail" class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs font-normal text-ink-muted" data-test="roster-email">
        <EmailText :email="row.email" empty="No email" />
        <span v-if="emailProblem(row)" :class="[BADGE_BASE, toneClass('warning')]" :title="driverEmailProblemText(emailProblem(row)!)">Looks cut off</span>
      </div>
    </template>
    <template #cell-consent="{ row }"><DriverConsentCell :row="consent?.get(row.id)" /></template>
    <template #cell-samsara_username="{ row }">{{ row.samsara_username || "—" }}</template>
    <template #cell-phone="{ row }"><PhoneContact :phone="row.phone" :name="row.full_name" /></template>
    <template #cell-email="{ row }">
      <div v-if="row.email" class="space-y-0.5">
        <div><EmailText :email="row.email" /></div>
        <span v-if="emailProblem(row)" :class="[BADGE_BASE, toneClass('warning')]" :title="driverEmailProblemText(emailProblem(row)!)">Looks cut off</span>
      </div>
      <span v-else class="text-ink-tertiary">—</span>
    </template>
    <template #cell-current_hos_status="{ row }">
      <span
        v-if="row.current_hos_status"
        :class="[BADGE_BASE, toneClass(hosStatusBadge(row.current_hos_status).tone)]"
        :title="hosAgo(row.current_hos_at)"
        >{{ hosStatusBadge(row.current_hos_status).label }}</span
      >
      <span v-else class="text-xs text-ink-tertiary">—</span>
    </template>
    <template #cell-current_hos_vehicle="{ row }">{{ row.current_hos_vehicle || "—" }}</template>
    <template #cell-current_location="{ row }">{{ row.current_location || "—" }}</template>
    <template #cell-app_access="{ row }">
      <div
        class="inline-flex items-center gap-1.5"
        :title="row.app_username ? `Username: ${row.app_username}` : 'No app login yet — use the row menu to create one'"
      >
        <span :class="[BADGE_BASE, toneClass(accessBadge(row).tone)]">
          {{ accessBadge(row).label }}
        </span>
        <span v-if="row.app_username" class="font-mono text-xs text-ink-muted">{{ row.app_username }}</span>
      </div>
    </template>
    <template #cell-file="{ row }">
      <FileCell
        v-if="overviewByDriver.get(row.id)"
        :papers="overviewByDriver.get(row.id)!.papers ?? []"
        :paper-count="overviewByDriver.get(row.id)!.paper_count ?? 0"
        :items="overviewByDriver.get(row.id)!.requirements"
        :subject-label="row.full_name"
        :outstanding="overviewByDriver.get(row.id)!.attention"
        @open="emit('open-file', row, $event)"
        @drop="emit('upload-file', row, $event[0]!)"
        @outstanding="emit('outstanding', row)"
      />
      <span v-else class="text-ink-tertiary">—</span>
    </template>
    <!-- The date cells NAVIGATE, they do not edit (D-ROS1). `?section=qualification` is a public
         surface (D-ROS5) and the qualification section is where a requirement is recorded, with
         the driver's whole file around it. `RequirementDrawer` is a shared component since
         UNIT-FILES-PLAN UF0, but editing a requirement out of its file is still the thing D-ROS1
         refuses — a grid cell does not know what else that driver is missing. -->
    <template #cell-cdl_expiry="{ row }">
      <RouterLink
        v-if="expiry(row.id, 'cdl')"
        :to="`/drivers/${row.id}?section=qualification`"
        :class="expiry(row.id, 'cdl')!.urgent ? [BADGE_BASE, toneClass(expiry(row.id, 'cdl')!.tone)] : 'text-ink-secondary tabular-nums'"
      >{{ expiry(row.id, "cdl")!.label }}</RouterLink>
      <span v-else class="text-ink-tertiary">—</span>
    </template>
    <template #cell-medical_expiry="{ row }">
      <RouterLink
        v-if="expiry(row.id, 'medical_card')"
        :to="`/drivers/${row.id}?section=qualification`"
        :class="expiry(row.id, 'medical_card')!.urgent ? [BADGE_BASE, toneClass(expiry(row.id, 'medical_card')!.tone)] : 'text-ink-secondary tabular-nums'"
      >{{ expiry(row.id, "medical_card")!.label }}</RouterLink>
      <span v-else class="text-ink-tertiary">—</span>
    </template>
    <template #cell-hazmat_expiry="{ row }">
      <RouterLink
        v-if="expiry(row.id, 'endorsement_hazmat')"
        :to="`/drivers/${row.id}?section=qualification`"
        :class="expiry(row.id, 'endorsement_hazmat')!.urgent ? [BADGE_BASE, toneClass(expiry(row.id, 'endorsement_hazmat')!.tone)] : 'text-ink-secondary tabular-nums'"
      >{{ expiry(row.id, "endorsement_hazmat")!.label }}</RouterLink>
      <span v-else class="text-ink-tertiary">—</span>
    </template>
    <template #cell-notes="{ row }"><NotesCell :id="row.id" kind="driver" :label="row.full_name" :summary="notes.summary.value[row.id]" /></template>
    <template #cell-vehicles="{ row }">{{ assignedUnits(row.id) }}</template>
    <template #cell-status="{ row }">
      <StatusBadge :status="row.status" />
      <span v-if="row.archived_at" :class="[BADGE_BASE, toneClass('neutral'), 'ml-2']">Archived</span>
    </template>
    <template #actions="{ row }">
      <KebabMenu v-if="session.can('roster')">
        <BaseButton class="kebab-item" @click="emit('edit', row)">Edit driver</BaseButton>
        <!-- A login is granted by NAME (DRIVER_IDENTITY_ROLES, SP11), narrower than roster manage:
             a safety manager edits the row and is refused the credential, so is not offered it. -->
        <BaseButton v-if="canManageDriverIdentity(session.role)" class="kebab-item" @click="emit('manage-access', row)">
          {{ row.user_id ? "Manage app login…" : "Create app login…" }}
        </BaseButton>
        <!-- No "Open qualification file…" since DQ-INTO-DRIVERS-PLAN DD4: the file is a section of the
             driver's own page, which the name and every expiry date on this row already open. -->
        <!-- Never "Delete". `drivers` is in RETENTION_FORBIDDEN and 0235 refuses the DELETE for
             everybody, service role included — §391.51 keeps the file for employment plus three
             years. The word on the button matches what the database will actually do. -->
        <BaseButton v-if="!row.archived_at" class="kebab-item" @click="emit('archive', row)">
          Archive…
        </BaseButton>
        <BaseButton v-else class="kebab-item" @click="emit('restore', row)">
          Restore to the roster
        </BaseButton>
      </KebabMenu>
    </template>
    <template #footer>
      <TablePagination
        :page="props.page"
        :page-size="props.pageSize"
        :total="props.total"
        @update:page="emit('update:page', $event)"
      />
    </template>
  </DataTable>
</template>
