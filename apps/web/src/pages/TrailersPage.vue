<script setup lang="ts">
import {
  AppIcon,
  useQueryState,
  SORT_DIRECTIONS,
  useUrlSort,
  FilterBar,
  TablePagination,
  DataTable,
  BulkActionBar,
  type DataTableColumn,
  DataWorkspace,
  AppButton as BaseButton,
  useConfirm,
  sortRows,
  AppCallout,
} from "@silvicom/ui";
import { PlusIcon } from "@silvicom/ui/icons";
import { ref, computed, watch } from "vue";
import { RouterLink } from "vue-router";
import { FILE_FILTERS, fileFilterOptions, PAPER_CHECK_ITEMS, TRAILER_TYPE_LABELS, VEHICLE_STATUSES, handPairingPatch, isStatusFromTms, matchesFileFilter, paperStanding, searchRecords, type RecordSearchFields, todayInZone, unitFileChip, type Trailer, type TrailerInput, type TrailerWrite } from "@silvicom/shared";
import { useTrailersOnLoadsQuery } from "@/composables/useTrailerLink";
import { gpsPairingNote } from "@/lib/trailerPairingNote";
import { useSessionStore } from "@/stores/session";
import {
  useTrailersQuery,
  useCreateTrailer,
  useUpdateTrailer,
  useRetireTrailer,
  useBulkUpdateTrailers,
} from "@/composables/useTrailers";
import { useVehiclesQuery } from "@/composables/useVehicles";
import { useUnitFilesQuery } from "@/composables/useCompliance";
import { useOrgTimezone } from "@/composables/useOrgTimezone";
import NotesCell from "@/components/notes/NotesCell.vue";
import NotesDrawer from "@/components/notes/NotesDrawer.vue";
import { withNotesColumn } from "@/components/notes/notesColumn";
import { useUnitNoteSummary } from "@/components/notes/useUnitNotes";
import FileCell from "@/components/files/FileCell.vue";
import FileGallery from "@/components/files/FileGallery.vue";
import FileUploadDialog from "@/components/files/FileUploadDialog.vue";
import { useUnitDropItems } from "@/composables/useFileDropItems";
import type { FileSubject } from "@/components/files/fileSubject";
import SlideOver from "@/components/SlideOver.vue";
import StatusBadge from "@/components/StatusBadge.vue";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import SearchMissEmpty from "@/components/ui/SearchMissEmpty.vue";
import KebabMenu from "@/components/KebabMenu.vue";
import InspectionExpiryCell from "@/features/maintenance/InspectionExpiryCell.vue";
import RosterFreshnessLine from "@/components/RosterFreshnessLine.vue";
import PageHeader from "@/components/ui/PageHeader.vue";
import TrailerForm from "@/features/roster/TrailerForm.vue";
import { useToastStore } from "@/stores/toast";
import UnitCoverSheetButton from "@/features/paper-intake/UnitCoverSheetButton.vue";
import { BADGE_BASE, toneClass } from "@/lib/badges";

const PAGE_SIZE = 20;
const session = useSessionStore();
const { data: trailers, isLoading, isError, refetch, isFetching, dataUpdatedAt } = useTrailersQuery();
/** The Notes column (UNIT-NOTES-PLAN D-UN12), only for a viewer holding the `notes` surface (D-UN14). */
const notes = useUnitNoteSummary("trailer", dataUpdatedAt);
const { data: vehicles } = useVehiclesQuery();
const toast = useToastStore();
const ask = useConfirm();

// ── filters ─────────────────────────────────────────────────────────────────────
// Filters, sort and page live in the URL (D-US2), so reload, a pasted link and Back keep the list.
const qs = useQueryState();
const search = qs.param("search");
const statusFilter = qs.param("status", VEHICLE_STATUSES, "active");
const reeferFilter = qs.param("reefer", ["reefer", "non"]);
/** The file chip's filter — the chip and the filter both ask `unitFileChip` (UNIT-FILES-PLAN UF4). */
const fileFilter = qs.param("file", FILE_FILTERS);
const fileOptions = fileFilterOptions();
const unitFilesQ = useUnitFilesQuery("trailer");
// The carrier's calendar day, as the Vehicles page judges its cells (D-PREC5).
const { zone } = useOrgTimezone();
const today = computed(() => todayInZone(new Date(), zone.value));
const fileById = computed(() => new Map((unitFilesQ.data.value?.units ?? []).map((u) => [u.subject_id, u])));
const chipById = computed(() => new Map([...fileById.value].map(([id, u]) => [id, unitFileChip(u)])));
/** The inspection column shows the trailer's standing on the paper, as the Vehicles page does (D-UF3). */
const inspection = (t: Trailer) =>
  paperStanding(fileById.value.get(t.id)?.items.find((i) => i.key === PAPER_CHECK_ITEMS.inspection));
const statusOptions = [
  { value: "", label: "All statuses" },
  ...VEHICLE_STATUSES.map((s) => ({ value: s, label: s })),
];
// "active" is where the list opens, not a narrowing anybody chose: it does not count, and clearing returns to it.
const activeFilterCount = computed(
  () => (search.value.trim() ? 1 : 0) + (statusFilter.value !== "active" ? 1 : 0) + (reeferFilter.value ? 1 : 0) + (fileFilter.value ? 1 : 0),
);
function resetFilters() {
  qs.set({ search: undefined, status: undefined, reefer: undefined, file: undefined });
}
const reeferOptions = [
  { value: "", label: "All trailers" },
  { value: "reefer", label: "Reefers only" },
  { value: "non", label: "Non-reefers" },
];

const passesFilters = (t: Trailer) => {
  if (statusFilter.value && t.status !== statusFilter.value) return false;
  if (reeferFilter.value === "reefer" && !t.is_reefer) return false;
  if (reeferFilter.value === "non" && t.is_reefer) return false;
  if (fileFilter.value) {
    const chip = chipById.value.get(t.id);
    if (!chip || !matchesFileFilter(chip, fileFilter.value)) return false;
  }
  return true;
};
/**
 * What the search reads — every column the list shows, the two truck columns included. Until
 * 2026-12-06 they were not searched: a truck's number found the trailer it hauls for none of 219
 * paired trucks, and "806" listed nine trailers whose plates start 806 instead (search audit).
 */
const searchFields = (t: Trailer): RecordSearchFields => {
  const load = onLoads.byTrailerId.value.get(t.id);
  return {
    names: [t.make, t.model, t.year == null ? null : String(t.year), t.trailer_type ? TRAILER_TYPE_LABELS[t.trailer_type] : null],
    units: [t.unit_number, vehUnitOrNull(t.assigned_vehicle_id), vehUnitOrNull(load?.vehicleId ?? null)],
    ids: [t.plate, t.vin, load?.ref],
  };
};

const getVal = (t: Trailer, key: string): unknown =>
  key === "dot_annual_inspection_expires_at" ? inspection(t).goodUntil : (t as unknown as Record<string, unknown>)[key];
/** Sorted, then searched: the trailer the term names exactly first, close matches only when nothing matched as typed. */
const found = computed(() => searchRecords(sortRows((trailers.value ?? []).filter(passesFilters), sort.value, getVal), search.value, searchFields));
const filtered = computed(() => found.value.rows);
/** Trailers the search finds that the other filters hide — the empty state offers them (SearchMissEmpty). */
const hiddenMatches = computed(() =>
  search.value.trim() && filtered.value.length === 0 ? searchRecords(trailers.value ?? [], search.value, searchFields).rows.length : 0,
);
function showHidden() {
  statusFilter.value = ""; // "All statuses" — written `any`, since "Active" is where the list opens
  reeferFilter.value = "";
  fileFilter.value = "";
}

const page = qs.page();
watch([search, statusFilter, reeferFilter, fileFilter], () => (page.value = 1));

/** One gallery for the whole list, never one per row. */
const gallery = ref<{ subject: FileSubject; label: string; startId: string | null } | null>(null);
function openGallery(t: Trailer, documentId?: string) {
  gallery.value = { subject: { type: "trailer", id: t.id }, label: `Trailer ${t.unit_number}`, startId: documentId ?? null };
}
/**
 * Add a paper without leaving the list (DQ-FILE-COLUMN): a drop on the File cell carries its scan in,
 * "Upload paper…" in the row menu opens it empty. Filing is the equipment section's write (D-UF5).
 */
const upload = ref<{ unit: Trailer; file: File | null } | null>(null);
const uploadId = computed(() => upload.value?.unit.id ?? null);
const { items: uploadItems, outstanding: uploadOutstanding } = useUnitDropItems("trailer", uploadId);
function openUpload(t: Trailer, file?: File) {
  if (session.can("equipment")) upload.value = { unit: t, file: file ?? null };
}
const pageRows = computed(() =>
  filtered.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE),
);

const onLoads = useTrailersOnLoadsQuery();
const vehUnitOrNull = (id: string | null) => (id ? (vehicles.value?.find((v) => v.id === id)?.unit_number ?? null) : null);
const vehUnit = (id: string | null) => vehUnitOrNull(id) ?? "—";

/*
 * `card:` — where each column stands on a phone (SMALL-SCREENS-PLAN.md D-SM2, A3, 2026-11-14). Chosen
 * with this list open, not derived: the derived card leads with the first three columns, which here
 * are not the three a reader compares down the list.
 */
const columns: DataTableColumn[] = [
  { key: "unit_number", label: "Unit", sortable: true, cellClass: "font-medium text-ink", card: "title" },
  { key: "file", label: "File", card: "detail" },
  // The VIN — McLeod's dbo.trailer.serial_number, on all 244 active trailers (2026-12-06) — is the
  // cell's second line, as on the Vehicles list (owner, 2026-12-06), not a column of its own.
  { key: "trailer", label: "Make / Model", cellClass: "text-ink-secondary", card: "sentence" },
  { key: "trailer_type", label: "Type", sortable: true, card: "sentence" },
  {
    key: "reefer_tank_capacity_gal",
    card: "detail",
    label: "Reefer tank",
    sortable: true,
    numeric: true,
    cellClass: "text-ink-secondary",
  },
  // Two sources, two columns (TRAILER-LINK-PLAN D-TL1): the load McLeod put the trailer on, and the
  // truck the GPS last saw it with. They are different questions and disagree often, so neither stands in
  // for the other.
  { key: "on_load", label: "On load (McLeod)", cellClass: "text-ink-secondary", card: "figure" },
  { key: "assigned_vehicle_id", label: "GPS pairing", cellClass: "text-ink-secondary", card: "figure" },
  { key: "dot_annual_inspection_expires_at", label: "Annual inspection", sortable: true, card: "figure" },
  { key: "status", label: "Status", sortable: true, card: "status" },
];
const shownColumns = computed(() => withNotesColumn(columns, notes.on.value, "file"));
const { sort, onSort } = useUrlSort(
  qs.param("sort", columns.filter((c) => c.sortable).map((c) => c.key)),
  qs.param("dir", SORT_DIRECTIONS),
);

// ── selection (bulk edit) ─────────────────────────────────────────────────────────
const selected = ref<Set<string>>(new Set());
const selectedCount = computed(() => selected.value.size);

// ── mutations ─────────────────────────────────────────────────────────────────────
const createTrailer = useCreateTrailer();
const updateTrailer = useUpdateTrailer();
const retireTrailer = useRetireTrailer();
const bulkUpdate = useBulkUpdateTrailers();
const saving = computed(() => createTrailer.isPending.value || updateTrailer.isPending.value);

const drawerOpen = ref(false);
const editing = ref<Trailer | null>(null);
function openNew() {
  editing.value = null;
  drawerOpen.value = true;
}
function openEdit(t: Trailer) {
  editing.value = t;
  drawerOpen.value = true;
}

async function onSubmit(input: TrailerInput) {
  try {
    // A pairing a person changes is marked theirs, so the daily GPS run leaves it alone (Q-TL3); the
    // schema turns a cleared select into "absent", so the clear is written out explicitly here.
    const hand = editing.value
      ? handPairingPatch(editing.value.assigned_vehicle_id ?? null, input.assigned_vehicle_id ?? null)
      : handPairingPatch(null, input.assigned_vehicle_id ?? null);
    const saved: TrailerWrite = hand ? { ...input, ...hand } : input;
    if (editing.value) await updateTrailer.mutateAsync({ id: editing.value.id, input: saved });
    else await createTrailer.mutateAsync(saved);
    drawerOpen.value = false;
    toast.success(editing.value ? "Trailer updated" : "Trailer created");
  } catch (e) {
    toast.error("Could not save trailer", e instanceof Error ? e.message : undefined);
  }
}

const statusFromTms = (t: Trailer) =>
  isStatusFromTms({ link: t.mcleod_trailer_id, identity_source: t.identity_source });

async function bulkSet(patch: { is_reefer?: boolean; status?: Trailer["status"] }) {
  // Q-7: a status write on a McLeod-linked trailer is reverted by the next roster sweep, so a bulk
  // retire leaves those rows out and says how many — rather than reporting a change that won't hold.
  const ids = [...selected.value];
  const byId = new Map((trailers.value ?? []).map((t) => [t.id, t]));
  const writable = patch.status ? ids.filter((id) => !statusFromTms(byId.get(id)!)) : ids;
  const skipped = ids.length - writable.length;
  try {
    const n = await bulkUpdate.mutateAsync({ ids: writable, patch });
    selected.value = new Set();
    toast.success(
      `Updated ${n} trailer${n === 1 ? "" : "s"}`,
      skipped ? `${skipped} set in McLeod were left alone. Retire them there.` : undefined,
    );
  } catch (e) {
    toast.error("Bulk update failed", e instanceof Error ? e.message : undefined);
  }
}

async function toggleReefer(t: Trailer) {
  try {
    await bulkUpdate.mutateAsync({ ids: [t.id], patch: { is_reefer: !t.is_reefer } });
    toast.success(t.is_reefer ? "Unmarked as reefer" : "Marked as reefer");
  } catch (e) {
    toast.error("Update failed", e instanceof Error ? e.message : undefined);
  }
}

async function onRetire(t: Trailer) {
  // The product's dialog, red: a retired trailer leaves the active list (D-US7). Its history is kept.
  const asked = await ask({
    title: `Retire trailer ${t.unit_number}?`,
    message: "Its history is preserved.",
    confirmLabel: "Retire",
    tone: "danger",
  });
  if (asked) {
    try {
      await retireTrailer.mutateAsync(t.id);
      toast.success(`Trailer ${t.unit_number} retired`);
    } catch (e) {
      toast.error("Could not retire trailer", e instanceof Error ? e.message : undefined);
    }
  }
}
</script>

<template>
  <div class="space-y-6">
    <PageHeader
      description="Trailers in your fleet, from McLeod. Type (Reefer / Dry) is set by you with the buttons below — only reefers are checked against reefer (ULSR) fuel. Paired tractor is inferred from GPS co-location over the last 5 days; Status is the trailer's active/retired state."
    >
      <template #actions>
        <template v-if="session.can('equipment')">
          <BaseButton variant="primary" @click="openNew">
            <AppIcon :icon="PlusIcon" class="-ml-0.5 size-5" aria-hidden="true" /> New trailer
          </BaseButton>
        </template>
      </template>
      <template #freshness><RosterFreshnessLine /></template>
    </PageHeader>

    <AppCallout v-if="found.close" tone="info">No trailer matches “{{ search.trim() }}” as typed — these are the close matches.</AppCallout>

    <DataWorkspace>
    <FilterBar
      v-model:search="search"
      embedded
      search-placeholder="Search unit, truck, make, plate, VIN, load…"
      :count="filtered.length"
      count-label="trailers"
      :active-count="activeFilterCount"
      @clear-all="resetFilters"
    >
      <template #filters>
        <FilterSelect v-model="reeferFilter" label="Type" :options="reeferOptions" />
        <FilterSelect v-model="statusFilter" label="Status" :options="statusOptions" />
        <FilterSelect v-model="fileFilter" label="File" :options="fileOptions" />
      </template>
    </FilterBar>

    <!-- Bulk action bar -->
    <BulkActionBar v-if="session.can('equipment')" :count="selectedCount" @clear="selected = new Set()">
      <UnitCoverSheetButton subject="trailer" :ids="[...selected]" />
      <BaseButton size="sm" :disabled="bulkUpdate.isPending.value" @click="bulkSet({ is_reefer: true })">Mark as reefer</BaseButton>
      <BaseButton size="sm" :disabled="bulkUpdate.isPending.value" @click="bulkSet({ is_reefer: false })">Unmark reefer</BaseButton>
      <BaseButton size="sm" :disabled="bulkUpdate.isPending.value" @click="bulkSet({ status: 'retired' })">Retire</BaseButton>
    </BulkActionBar>

    <DataTable
      embedded
      :columns="shownColumns"
      :rows="pageRows"
      row-key="id"
      :loading="isLoading"
      :error="isError ? 'Could not load the trailers.' : null"
      :retrying="isFetching"
      :sort="sort"
      :selectable="session.can('equipment')"
      :selected="selected"
      @update:selected="selected = $event"
      @sort="onSort"
      @retry="refetch"
    >
      <!-- The trailer's own page (UF5), as the truck's unit number has always opened the truck's. -->
      <template #cell-unit_number="{ row }">
        <RouterLink :to="`/trailers/${row.id}`" class="font-medium text-link hover:text-link-hover">{{ row.unit_number }}</RouterLink>
      </template>
      <template #cell-file="{ row }">
        <FileCell
          v-if="fileById.get(row.id)"
          :papers="fileById.get(row.id)!.papers ?? []"
          :paper-count="fileById.get(row.id)!.paper_count ?? 0"
          :items="fileById.get(row.id)!.items"
          :subject-label="`Trailer ${row.unit_number}`"
          @open="openGallery(row, $event)"
          @drop="openUpload(row, $event[0])"
        />
        <span v-else class="text-ink-tertiary">—</span>
      </template>
      <template #cell-notes="{ row }"><NotesCell kind="trailer" :id="row.id" :label="row.unit_number" :summary="notes.summary.value[row.id]" /></template>
      <template #empty>
        <p v-if="(trailers ?? []).length === 0">No trailers yet. Add one, or sync from Samsara.</p>
        <SearchMissEmpty v-else :hidden="hiddenMatches" noun="trailers" @show="showHidden" />
      </template>
      <template #cell-trailer="{ row }">
        {{ [row.year, row.make, row.model].filter(Boolean).join(" ") || "—" }}
        <span v-if="row.vin" class="block font-mono text-xs text-ink-tertiary">{{ row.vin }}</span>
      </template>
      <template #cell-trailer_type="{ row }">
        <span v-if="row.trailer_type === 'tanker'" :class="[BADGE_BASE, toneClass('caution')]">Tanker</span>
        <span v-else-if="row.trailer_type" :class="[BADGE_BASE, toneClass('neutral')]">
          {{ TRAILER_TYPE_LABELS[row.trailer_type] }}
        </span>
        <span v-else class="text-xs text-ink-tertiary">Not set</span>
      </template>
      <template #cell-reefer_tank_capacity_gal="{ row }">{{
        row.is_reefer ? row.reefer_tank_capacity_gal + " gal" : "N/A"
      }}</template>
      <template #cell-on_load="{ row }">
        <template v-if="onLoads.byTrailerId.value.get(row.id)">
          {{ vehUnit(onLoads.byTrailerId.value.get(row.id)!.vehicleId) }}
          <span class="block text-xs text-ink-tertiary">Load {{ onLoads.byTrailerId.value.get(row.id)!.ref ?? "—" }}</span>
        </template>
        <span v-else>—</span>
      </template>
      <template #cell-assigned_vehicle_id="{ row }">
        {{ vehUnit(row.assigned_vehicle_id) }}
        <span v-if="gpsPairingNote(row)" class="block text-xs text-ink-tertiary">{{ gpsPairingNote(row) }}</span>
      </template>
      <template #cell-dot_annual_inspection_expires_at="{ row }">
        <span v-if="!fileById.get(row.id)" class="text-ink-tertiary">—</span>
        <InspectionExpiryCell v-else :expires-on="inspection(row).goodUntil" :today="today" />
        <span
          v-if="fileById.get(row.id) && inspection(row).source === 'date_only'"
          class="ml-1 text-xs text-ink-tertiary"
          title="McLeod's date — no paper is filed for it yet"
        >date only</span>
      </template>
      <template #cell-status="{ row }"><StatusBadge :status="row.status" /></template>
      <template #actions="{ row }">
        <KebabMenu v-if="session.can('equipment')">
          <BaseButton class="kebab-item" @click="openEdit(row)">Edit</BaseButton>
          <BaseButton class="kebab-item" @click="openUpload(row)">Upload paper…</BaseButton>
          <BaseButton class="kebab-item" @click="toggleReefer(row)">
            {{ row.is_reefer ? "Unmark reefer" : "Mark as reefer" }}
          </BaseButton>
          <BaseButton
            v-if="row.status !== 'retired' && !statusFromTms(row)"
            class="kebab-item kebab-item-danger"
            @click="onRetire(row)"
          >
            Retire
          </BaseButton>
        </KebabMenu>
      </template>
      <template #footer>
        <TablePagination
          :page="page"
          :page-size="PAGE_SIZE"
          :total="filtered.length"
          @update:page="page = $event"
        />
      </template>
    </DataTable>
    </DataWorkspace>

    <NotesDrawer />
    <FileGallery
      :subject="gallery?.subject ?? null"
      :subject-label="gallery?.label ?? ''"
      :start-id="gallery?.startId ?? null"
      @close="gallery = null"
    />
    <FileUploadDialog
      :subject="upload ? { type: 'trailer', id: upload.unit.id } : null"
      :subject-label="upload ? `Trailer ${upload.unit.unit_number}` : ''"
      :items="uploadItems"
      :outstanding="uploadOutstanding"
      :initial-file="upload?.file ?? null"
      :file-link="upload ? `/trailers/${upload.unit.id}?section=file` : '/trailers'"
      @close="upload = null"
    />

    <SlideOver
      :open="drawerOpen"
      :title="editing ? 'Edit trailer' : 'New trailer'"
      @close="drawerOpen = false"
    >
      <TrailerForm
        :trailer="editing"
        :vehicles="vehicles ?? []"
        @submit="onSubmit"
      />
      <template #footer>
        <BaseButton @click="drawerOpen = false">Cancel</BaseButton>
        <BaseButton form="trailer-form" type="submit" variant="primary" :disabled="saving">
          {{ saving ? "Saving…" : "Save trailer" }}
        </BaseButton>
      </template>
    </SlideOver>
  </div>
</template>
