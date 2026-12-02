<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  matchesRecordSearch,
  UNIT_PAPER_GROUP_LABELS,
  UNIT_PAPER_GROUPS,
  UNIT_PAPER_KIND_LABELS,
  UNIT_PAPER_KINDS,
  unitPaperItemKey,
  type UnitPaperGroup,
  type UnitPaperKind,
  type UnitPaperRow,
} from "@silvicom/shared";
import {
  AppCallout,
  AppButton as BaseButton,
  AppCombobox as ComboSelect,
  AppDateField,
  AppFormField as FormField,
  DataTable,
  DataWorkspace,
  FilterBar,
  TablePagination,
  useQueryState,
  type DataTableColumn,
} from "@silvicom/ui";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import PageHeader from "@/components/ui/PageHeader.vue";
import SlideOver from "@/components/SlideOver.vue";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { formatDate } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import { fetchPaperUrl, useAcceptUnitPapers, useDiscardUnitPaper, useReadUnitPapers, useUnitPapersQuery } from "@/composables/useUnitPapers";

/**
 * Vehicles › Papers to check (UNIT-RECORDS-PLAN UR2). Every truck and trailer paper on file with no record
 * behind it — the McLeod import's 1,359 — read by the document reader, waiting for a person to accept or
 * correct its dates. Accepting writes the record the file, the alerts and the lists read (D-UR1).
 *
 * The groups are the API's (`groupUnitPapers`, shared): "Accept all that agree" is offered only for papers
 * whose date McLeod confirms, as proposed (Q-UR1, owner 2026-12-01); everything else is one paper at a time,
 * through the drawer, with the paper a click away.
 */
const toast = useToastStore();
const review = useUnitPapersQuery();
const readPapers = useReadUnitPapers();
const accept = useAcceptUnitPapers();
const discard = useDiscardUnitPaper();

const data = computed(() => review.data.value);
const rows = computed<UnitPaperRow[]>(() => data.value?.rows ?? []);

// ── filters: the group and a unit search, in the URL (D-US2) ─────────────────────────────────────
const qs = useQueryState();
const search = qs.param("search");
const groupParam = qs.param("group");
const group = computed<UnitPaperGroup | "">({
  get: () => ((UNIT_PAPER_GROUPS as readonly string[]).includes(groupParam.value) ? (groupParam.value as UnitPaperGroup) : ""),
  set: (v) => (groupParam.value = v),
});
const groupOptions = computed(() => [
  { value: "", label: "All papers" },
  ...UNIT_PAPER_GROUPS.map((g) => ({ value: g, label: `${UNIT_PAPER_GROUP_LABELS[g]} (${data.value?.counts[g] ?? 0})` })),
]);
const filtered = computed(() =>
  rows.value.filter((r) => (!group.value || r.group === group.value) && matchesRecordSearch(search.value, { units: [r.unitNumber] })),
);
const activeCount = computed(() => (group.value ? 1 : 0) + (search.value.trim() ? 1 : 0));
function clearFilters(): void {
  group.value = "";
  search.value = "";
}

const PAGE_SIZE = 50;
const page = qs.page();
watch([search, group], () => (page.value = 1));
const paged = computed(() => filtered.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));

const GROUP_TONE: Record<UnitPaperGroup, string> = { agree: "success", disagree: "warning", history: "neutral", unread: "caution", reading: "info" };
const unitLabel = (r: UnitPaperRow) => `${r.subjectType === "tractor" ? "Truck" : "Trailer"} ${r.unitNumber}`;
const unitLink = (r: UnitPaperRow) => (r.subjectType === "tractor" ? `/vehicles/${r.subjectId}` : `/trailers/${r.subjectId}`);

const columns: DataTableColumn[] = [
  { key: "unit", label: "Unit", width: "md", card: "title" },
  { key: "paper", label: "Paper", width: "lg", card: "sentence" },
  { key: "issuedOn", label: "Paper dated", headerClass: "w-36", card: "figure" },
  { key: "expiresOn", label: "Good until", headerClass: "w-36", card: "figure" },
  { key: "mcleod", label: "McLeod says", headerClass: "w-36", cellClass: "text-ink-secondary", card: "figure" },
  { key: "actions", label: "", headerClass: "w-56", card: "status" },
];

// ── actions ──────────────────────────────────────────────────────────────────────────────────────
const agreeing = computed(() => rows.value.filter((r) => r.group === "agree"));
async function acceptAllAgreeing(): Promise<void> {
  const items = agreeing.value.map((r) => ({ id: r.id, kind: r.kind, issuedOn: r.issuedOn!, expiresOn: r.expiresOn! }));
  try {
    const out = await accept.mutateAsync({ items, bulk: true });
    if (out.refused.length) toast.error(`${out.accepted.length} accepted, ${out.refused.length} not`, out.refused[0]!.reason);
    else toast.success(`${out.accepted.length} ${out.accepted.length === 1 ? "paper" : "papers"} accepted`, "Each truck and trailer file now shows its record.");
  } catch (e) {
    toast.error("Could not accept those papers", e instanceof Error ? e.message : undefined);
  }
}

async function startReading(): Promise<void> {
  try {
    const out = await readPapers.mutateAsync();
    toast.success(out.queued ? "Reading the papers on file" : "Already reading", "Papers appear here as each one is read. This page updates by itself.");
  } catch (e) {
    toast.error("Could not start reading", e instanceof Error ? e.message : undefined);
  }
}

async function view(r: UnitPaperRow): Promise<void> {
  try {
    window.open(await fetchPaperUrl(r.documentId), "_blank", "noopener");
  } catch (e) {
    toast.error("Could not open the paper", e instanceof Error ? e.message : undefined);
  }
}

// ── one paper: check, correct, accept or set aside ──────────────────────────────────────────────────
const checking = ref<UnitPaperRow | null>(null);
const form = reactive({ kind: "" as UnitPaperKind | "", issuedOn: "", expiresOn: "" });
function open(r: UnitPaperRow): void {
  checking.value = r;
  form.kind = r.kind;
  form.issuedOn = r.issuedOn ?? "";
  form.expiresOn = r.expiresOn ?? "";
}
/** A paper may be dated as another kind of the SAME item only (a cab card filed as a registration). */
const kindOptions = computed(() =>
  checking.value
    ? UNIT_PAPER_KINDS.filter((k) => unitPaperItemKey(k) === unitPaperItemKey(checking.value!.kind)).map((k) => ({ value: k, label: UNIT_PAPER_KIND_LABELS[k] }))
    : [],
);
const ready = computed(() => !!form.kind && /^\d{4}-\d{2}-\d{2}$/.test(form.issuedOn) && /^\d{4}-\d{2}-\d{2}$/.test(form.expiresOn));

async function acceptOne(): Promise<void> {
  const r = checking.value;
  if (!r || !ready.value) return;
  try {
    const out = await accept.mutateAsync({ items: [{ id: r.id, kind: form.kind as UnitPaperKind, issuedOn: form.issuedOn, expiresOn: form.expiresOn }], bulk: false });
    if (out.refused.length) {
      toast.error("Not accepted", out.refused[0]!.reason);
      return;
    }
    toast.success(`${UNIT_PAPER_KIND_LABELS[form.kind as UnitPaperKind]} recorded on ${unitLabel(r)}`);
    checking.value = null;
  } catch (e) {
    toast.error("Could not accept that paper", e instanceof Error ? e.message : undefined);
  }
}

async function setAside(): Promise<void> {
  const r = checking.value;
  if (!r) return;
  try {
    await discard.mutateAsync({ id: r.id, reason: "Set aside on Papers to check: not a dated paper of this unit." });
    toast.success("Set aside", "The paper stays on the unit's file, with no record.");
    checking.value = null;
  } catch (e) {
    toast.error("Could not set that paper aside", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <div class="space-y-6">
    <PageHeader description="Truck and trailer papers on file that have no dates recorded yet. The reader proposes each paper's dates; you accept or correct them. Accepting records the paper on the unit's file, newest first, with older papers kept as its history." />

    <AppCallout v-if="data && data.notYetQueued > 0" tone="info">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <span>{{ data.notYetQueued }} {{ data.notYetQueued === 1 ? "paper on file has" : "papers on file have" }} not been read yet.</span>
        <BaseButton size="sm" :disabled="readPapers.isPending.value" @click="startReading">Read the papers on file</BaseButton>
      </div>
    </AppCallout>

    <AppCallout v-if="agreeing.length" tone="success">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <span>{{ agreeing.length }} {{ agreeing.length === 1 ? "paper's date matches" : "papers' dates match" }} McLeod exactly.</span>
        <BaseButton size="sm" variant="primary" :disabled="accept.isPending.value" @click="acceptAllAgreeing">
          {{ accept.isPending.value ? "Accepting…" : `Accept all ${agreeing.length} that agree` }}
        </BaseButton>
      </div>
    </AppCallout>

    <DataWorkspace>
      <FilterBar
        v-model:search="search"
        embedded
        search-placeholder="Search unit…"
        :count="filtered.length"
        count-label="papers"
        :active-count="activeCount"
        @clear-all="clearFilters"
      >
        <template #filters>
          <FilterSelect v-model="group" label="Group" :options="groupOptions" />
        </template>
      </FilterBar>

      <DataTable
        embedded
        :columns="columns"
        :rows="paged"
        row-key="id"
        :loading="review.isLoading.value"
        :error="review.isError.value ? 'Could not load the papers to check.' : null"
        :retrying="review.isFetching.value"
        :empty-text="activeCount ? 'No papers match these filters.' : 'Nothing to check. Every truck and trailer paper on file has its dates recorded.'"
        @retry="review.refetch()"
      >
        <template #cell-unit="{ row }">
          <RouterLink :to="unitLink(row as UnitPaperRow)" class="text-link hover:text-link-hover">{{ unitLabel(row as UnitPaperRow) }}</RouterLink>
        </template>
        <template #cell-paper="{ row }">
          <span class="text-ink">{{ UNIT_PAPER_KIND_LABELS[(row as UnitPaperRow).kind] }}</span>
          <span v-if="(row as UnitPaperRow).kind !== (row as UnitPaperRow).filedKind" class="mt-0.5 block text-xs text-ink-muted">filed as {{ UNIT_PAPER_KIND_LABELS[(row as UnitPaperRow).filedKind] }}</span>
          <span :class="['mt-1', BADGE_BASE, toneClass(GROUP_TONE[(row as UnitPaperRow).group])]">{{ UNIT_PAPER_GROUP_LABELS[(row as UnitPaperRow).group] }}</span>
        </template>
        <template #cell-issuedOn="{ row }">{{ (row as UnitPaperRow).issuedOn ? formatDate((row as UnitPaperRow).issuedOn) : "—" }}</template>
        <template #cell-expiresOn="{ row }">{{ (row as UnitPaperRow).expiresOn ? formatDate((row as UnitPaperRow).expiresOn) : "—" }}</template>
        <template #cell-mcleod="{ row }">{{ (row as UnitPaperRow).group === "history" ? "Older paper" : (row as UnitPaperRow).mcleodExpiresOn ? formatDate((row as UnitPaperRow).mcleodExpiresOn) : "No date" }}</template>
        <template #cell-actions="{ row }">
          <div class="flex justify-end gap-2">
            <BaseButton variant="ghost" size="sm" class="px-0 font-medium text-link hover:text-link-hover" :aria-label="`View the paper for ${unitLabel(row as UnitPaperRow)}`" @click="view(row as UnitPaperRow)">View</BaseButton>
            <BaseButton v-if="(row as UnitPaperRow).group !== 'reading'" size="sm" @click="open(row as UnitPaperRow)">Check</BaseButton>
          </div>
        </template>
        <template #footer>
          <TablePagination :page="page" :page-size="PAGE_SIZE" :total="filtered.length" @update:page="page = $event" />
        </template>
      </DataTable>
    </DataWorkspace>

    <SlideOver :open="checking !== null" size="lg" title="Check the dates" @close="checking = null">
      <div v-if="checking" class="space-y-5">
        <div class="flex items-center justify-between gap-3">
          <p class="text-sm text-ink-secondary">{{ unitLabel(checking) }} · {{ UNIT_PAPER_GROUP_LABELS[checking.group] }}</p>
          <BaseButton size="sm" @click="view(checking)">View paper</BaseButton>
        </div>
        <AppCallout v-if="checking.group === 'unread'" tone="caution">The reader could not find the dates on this paper. Open it and type them in.</AppCallout>
        <AppCallout v-else-if="checking.group === 'history'" tone="info">A newer paper of this kind is on the unit, so this one is recorded as history and changes no current date.</AppCallout>
        <AppCallout v-else-if="checking.group === 'disagree'" tone="warning">
          McLeod says {{ checking.mcleodExpiresOn ? formatDate(checking.mcleodExpiresOn) : "nothing" }}. Check the paper: the date you accept is the one every alert and list will use.
        </AppCallout>

        <FormField v-slot="{ id }" label="Paper">
          <ComboSelect :id="id" v-model="form.kind" :options="kindOptions" placeholder="Which paper is this?" />
        </FormField>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField v-slot="{ id }" :label="form.kind === 'annual_inspection' ? 'Inspected on' : 'Issued'">
            <AppDateField :id="id" v-model="form.issuedOn" />
          </FormField>
          <FormField v-slot="{ id }" label="Good until" :hint="form.kind === 'annual_inspection' ? 'Twelve months from the inspection (§396.17).' : undefined">
            <AppDateField :id="id" v-model="form.expiresOn" />
          </FormField>
        </div>
      </div>

      <template #footer>
        <div class="flex w-full items-center justify-between gap-3">
          <BaseButton variant="ghost" :disabled="discard.isPending.value || accept.isPending.value" @click="setAside">Not a dated paper</BaseButton>
          <div class="flex gap-3">
            <BaseButton variant="ghost" @click="checking = null">Cancel</BaseButton>
            <BaseButton variant="primary" :disabled="!ready || accept.isPending.value" @click="acceptOne">
              {{ accept.isPending.value ? "Saving…" : "Accept" }}
            </BaseButton>
          </div>
        </div>
      </template>
    </SlideOver>
  </div>
</template>
