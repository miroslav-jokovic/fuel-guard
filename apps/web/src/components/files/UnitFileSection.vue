<script setup lang="ts">
import { computed, ref } from "vue";
import {
  EQUIPMENT_GROUP_LABELS,
  EQUIPMENT_ITEMS,
  OWNERSHIP_LABELS,
  OWNERSHIP_TYPES,
  type DocumentRow,
  type OwnershipType,
  type UnitFileCell,
  type UnitFileRow,
} from "@silvicom/shared";
import { AppCallout, AppCard as BaseCard, AppButton as BaseButton, AppIcon, AppSelect } from "@silvicom/ui";
import { ArrowUpTrayIcon } from "@silvicom/ui/icons";
import { formatDate } from "@/lib/format";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import { useDocumentsQuery, useUnitFilesQuery } from "@/composables/useCompliance";
import { useSetVehicleOwnership } from "@/composables/useVehicles";
import { useSetTrailerOwnership } from "@/composables/useTrailers";
import DocumentDropCard from "@/components/files/DocumentDropCard.vue";
import RequirementDrawer from "@/components/files/RequirementDrawer.vue";
import CertificationHistory from "@/components/files/CertificationHistory.vue";
import DocumentPreview from "@/components/DocumentPreview.vue";
import SlideOver from "@/components/SlideOver.vue";
import SubjectFile from "@/components/files/SubjectFile.vue";
import type { RequirementRow } from "@/components/files/requirementRow";
import UnitRelationStrip from "./UnitRelationStrip.vue";
import { usePaperDrop } from "./usePaperDrop";
import { useUnitDropItems } from "@/composables/useFileDropItems";
import type { UnitFileSubject } from "./fileSubject";

/**
 * One truck's or trailer's file, as a section of its page (UNIT-FILES-PLAN UF5, D-UF1).
 *
 * The file is the ROLLUP's row for this unit — `GET /api/compliance/unit-files`, the read the Vehicles
 * and Trailers lists draw their cell from — never a second build in the browser: the list's chip and
 * this page's rows come from one `buildUnitFile` call on the server, so they cannot disagree about
 * the same truck. The page adds only what a list cell does not need: the papers' signed URLs for the
 * scan column and the viewer, the catalogue's labels, and the relations (D-UF2).
 *
 * The file itself is drawn by `SubjectFile`, the one layout a driver's file shares
 * (DRIVER-PAGE-REDESIGN-PLAN §5, Q-DP1 (a)); this keeps the reads, the ownership question and the
 * drawer. What a driver's file has and this does not, by decision rather than omission: no stamped
 * release (D-BD10 stamps a driver), no restricted kinds (equipment has none). "Print QR label" (UF9) and "Build binder" (UF8) are
 * HIDDEN until those steps ship — not drawn disabled, which would promise them.
 *
 * Writes are the equipment section's (D-UF5): a reader without `equipment: manage` sees the rows and
 * no drop zone, no drawer and no ownership control.
 */
const props = defineProps<{
  subject: UnitFileSubject;
  /** "654" — for the drawer's title and the accessible names. */
  unitNumber: string;
  plate?: string | null;
}>();

const session = useSessionStore();
const toast = useToastStore();
const canManage = computed(() => session.can("equipment"));
const subjectType = computed(() => props.subject.type);
const subjectId = computed<string | null>(() => props.subject.id);

const filesQ = useUnitFilesQuery(props.subject.type);
const docsQ = useDocumentsQuery(subjectType, subjectId);
const row = computed<UnitFileRow | null>(() => (filesQ.data.value?.units ?? []).find((u) => u.subject_id === props.subject.id) ?? null);

/**
 * The fleet's own papers (D-UF6): an insurance or IFTA row covered by the company's certification cites
 * a scan filed on the ORGANIZATION, which this unit's documents never hold. Without this read the row
 * said "Covered by the fleet's paper" and offered nothing to open — DQ-INTO-DRIVERS-PLAN DD5's "done
 * when" (the paper shows on a truck's file) half met, found 2026-11-06. Asked only when a row is
 * covered that way, and answered per kind by the route (`mayFile`: insurance and IFTA are the
 * equipment section's, the same one this file is), so it shows no paper this reader cannot open.
 */
const hasFleetPaper = computed(() => (row.value?.items ?? []).some((c) => c.fleetWide && c.documentId));
const orgDocsQ = useDocumentsQuery(ref("organization"), computed(() => (hasFleetPaper.value ? (session.orgId ?? null) : null)));

const loading = computed(() => filesQ.isLoading.value || docsQ.isLoading.value);
const retrying = computed(() => filesQ.isFetching.value || docsQ.isFetching.value || orgDocsQ.isFetching.value);
const errorMessage = computed<string | null>(() => (filesQ.isError.value || docsQ.isError.value ? "Could not load this unit's file." : null));
function retry(): void {
  void filesQ.refetch();
  void docsQ.refetch();
  if (hasFleetPaper.value) void orgDocsQ.refetch();
}

const specByKey = new Map(EQUIPMENT_ITEMS.map((s) => [s.key, s]));

// ── the ownership question (D-UF11) ──────────────────────────────────────────────────────────────
// Title and lease wait on it: while it is unknown they are neither required nor missing, and the office
// answers it here, where it is asked, rather than in the form two screens away.
// What a dropped scan can prove depends on it, so the drop options come from the composable the list's upload dialog shares.
const { items: dropItems } = useUnitDropItems(props.subject.type, subjectId);
const ownershipUnknownLabels = computed(() => (row.value?.ownership_unknown ?? []).map((k) => specByKey.get(k)?.label ?? k));
const setVehicleOwnership = useSetVehicleOwnership();
const setTrailerOwnership = useSetTrailerOwnership();
const ownershipOptions = [{ value: "", label: "Choose…" }, ...OWNERSHIP_TYPES.map((o) => ({ value: o, label: OWNERSHIP_LABELS[o] }))];
const ownershipChoice = ref("");
async function saveOwnership(): Promise<void> {
  const choice = ownershipChoice.value as OwnershipType | "";
  if (!choice) return;
  try {
    const payload = { id: props.subject.id, ownership: choice };
    await (props.subject.type === "tractor" ? setVehicleOwnership.mutateAsync(payload) : setTrailerOwnership.mutateAsync(payload));
    toast.success("Ownership set", `${OWNERSHIP_LABELS[choice]} — the file now asks for the right paper.`);
  } catch (e) {
    toast.error("Could not set ownership", e instanceof Error ? e.message : undefined);
  }
}

// ── the rows ──────────────────────────────────────────────────────────────────────────────────────
const docById = computed(() => {
  const m = new Map<string, DocumentRow>();
  for (const d of [...(docsQ.data.value ?? []), ...(orgDocsQ.data.value ?? [])]) if (d.url) m.set(d.id, d);
  return m;
});
const toRow = (c: UnitFileCell): RequirementRow => {
  const spec = specByKey.get(c.key);
  // A paper on file that nobody has dated (Q-UF13) is drawn and opened like evidence — it is the
  // thing the office reads the date off — while the row's state stays what the engine says: missing.
  const docId = c.documentId ?? c.paperOnFile?.documentId ?? null;
  const doc = docId ? docById.value.get(docId) : undefined;
  return {
    key: c.key,
    label: spec?.label ?? c.key,
    group: c.group,
    state: c.state,
    evidenceDate: c.evidenceDate,
    goodUntil: c.goodUntil,
    expiryUnknown: c.expiryUnknown,
    documentId: docId,
    // A fleet paper is filed on the organization (D-UF6); its URL comes from `orgDocsQ` above.
    documentUrl: doc?.url ?? null,
    documentThumbUrl: doc?.thumbUrl ?? (doc?.contentType.startsWith("image/") ? doc.url : null) ?? null,
    documentIsImage: doc?.contentType.startsWith("image/") ?? false,
    restricted: false,
    advisory: false,
    note: c.paperOnFile
      ? `Paper on file, not dated${c.dateOnly ? ` — McLeod says ${formatDate(c.dateOnly.goodUntil)}` : ""}`
      : c.dateOnly
      ? `Date only, no paper — McLeod says ${formatDate(c.dateOnly.goodUntil)}`
      : c.fleetWide
        ? "Covered by the fleet's paper"
        : null,
  };
};
const rows = computed<RequirementRow[]>(() => (row.value?.items ?? []).map(toRow));

// ── the viewer, the drawer, the drop card ─────────────────────────────────────────────────────────
const previewDocId = ref<string | null>(null);
const previewLabel = ref("");
const previewDoc = computed(() => (previewDocId.value ? (docById.value.get(previewDocId.value) ?? null) : null));
function openPreview(r: RequirementRow): void {
  if (!r.documentId) return;
  previewDocId.value = r.documentId;
  previewLabel.value = `${label.value} — ${r.label}`;
}
const label = computed(() => `${props.subject.type === "tractor" ? "Unit" : "Trailer"} ${props.unitNumber}`);

const openKey = ref<string | null>(null);
const presetDoc = ref<{ id: string; name: string } | null>(null);
function closeDrawer(): void {
  openKey.value = null;
  presetDoc.value = null;
}
/**
 * Recording an item opens the drawer; for an item whose paper is on file but not dated (Q-UF13) the
 * drawer CITES that paper, as it does a drop-first scan (D-DQ10), so the office types the date it reads
 * off the scan and uploads nothing. This is how the McLeod import's papers get their certifications.
 */
function openRequirement(key: string): void {
  const paper = row.value?.items.find((c) => c.key === key)?.paperOnFile ?? null;
  presetDoc.value = paper ? { id: paper.documentId, name: `The paper dated ${formatDate(paper.datedAt)}` } : null;
  openKey.value = key;
}
function onFiled(payload: { documentId: string; name: string; key: string }): void {
  uploadOpen.value = false;
  presetDoc.value = { id: payload.documentId, name: payload.name };
  openKey.value = payload.key;
}
/** A scan dropped on one paper's card: upload it as that item, then record its dates (§5). */
const droppable = computed(() => new Set(dropItems.value.map((i) => i.key)));
const { uploadingKey, dropPaper } = usePaperDrop(() => props.subject, () => dropItems.value);
async function onDrop(payload: { key: string; file: File }): Promise<void> {
  const filed = await dropPaper(payload);
  if (filed) onFiled(filed);
}
/**
 * "Upload a paper" — the drop-first card (D-DQ10) for a paper whose item the office names after
 * dropping it, e.g. a newer registration over one on file. It stood under the file as a full card;
 * an empty paper's card is its own drop target now, so it waits behind a button.
 */
const uploadOpen = ref(false);
</script>

<template>
  <div class="space-y-6">
    <BaseCard>
      <div class="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 class="text-sm font-semibold text-ink">File</h2>
          <p class="mt-1 text-xs text-ink-muted">{{ label }}<template v-if="plate"> · plate {{ plate }}</template></p>
        </div>
        <!-- "Print QR label" (UF9) and "Build binder" (UF8) stand here once they ship. -->
      </div>
      <UnitRelationStrip class="mt-4" :subject="subject" />
    </BaseCard>

    <AppCallout v-if="ownershipUnknownLabels.length" tone="warning" data-test="ownership-unknown">
      <p class="text-sm text-ink">
        Set ownership to check: {{ ownershipUnknownLabels.join(", ") }}. A title is asked of an owned unit, a lease of a leased one; until it is set neither counts as missing.
      </p>
      <div v-if="canManage" class="mt-3 flex items-center gap-2">
        <AppSelect v-model="ownershipChoice" :options="ownershipOptions" class="max-w-56" />
        <BaseButton size="sm" variant="primary" :disabled="!ownershipChoice || setVehicleOwnership.isPending.value || setTrailerOwnership.isPending.value" @click="saveOwnership">Set ownership</BaseButton>
      </div>
    </AppCallout>

    <p v-if="!loading && !errorMessage && !row" class="text-sm text-ink-muted">This unit is not in the file rollup yet.</p>

    <SubjectFile
      :rows="rows"
      :group-labels="EQUIPMENT_GROUP_LABELS"
      :loading="loading"
      :error="errorMessage"
      :retrying="retrying"
      :can-manage="canManage"
      :releasable="false"
      :releasing-key="null"
      :uploading-key="uploadingKey"
      :droppable="droppable"
      query-prefix="uf"
      empty-text="Nothing on file yet."
      @retry="retry"
      @open="openRequirement"
      @preview="openPreview"
      @drop="onDrop"
    >
      <template v-if="canManage" #actions>
        <BaseButton variant="secondary" size="sm" @click="uploadOpen = true">
          <AppIcon :icon="ArrowUpTrayIcon" class="size-4" aria-hidden="true" />
          Upload a paper
        </BaseButton>
      </template>
    </SubjectFile>

    <SlideOver :open="uploadOpen" size="lg" :title="`Upload a paper — ${label}`" @close="uploadOpen = false">
      <DocumentDropCard v-if="uploadOpen" :subject="subject" :items="dropItems" @filed="onFiled" />
    </SlideOver>

    <CertificationHistory :subject="subject" />

    <RequirementDrawer :open="openKey !== null" :subject="subject" :specs="EQUIPMENT_ITEMS" :item-key="openKey" :preset-document="presetDoc" @close="closeDrawer" />

    <DocumentPreview :open="previewDoc !== null" :label="previewLabel" :doc="previewDoc" @close="previewDocId = null" />
  </div>
</template>
