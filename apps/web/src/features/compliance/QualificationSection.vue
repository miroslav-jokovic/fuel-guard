<script setup lang="ts">
import { computed, ref } from "vue";
import {
  buildDqFile,
  DQ_GROUP_LABELS,
  DQ_ITEMS,
  FULL_SSN_PERMISSION,
  moduleEnabled,
  type DqFileItem,
  type DocumentRow,
} from "@silvicom/shared";
import { AppButton as BaseButton, AppIcon } from "@silvicom/ui";
import { ArrowUpTrayIcon } from "@silvicom/ui/icons";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import { useModulesQuery } from "@/composables/useModules";
import { useDriverQuery } from "@/composables/useDrivers";
import {
  useCertificationsQuery,
  useDispatchHoldQuery,
  useDocumentsQuery,
  useQualificationRecordsQuery,
} from "@/composables/useCompliance";
import DocumentDropCard from "@/components/files/DocumentDropCard.vue";
import ScreeningIdentityCard from "@/features/compliance/ScreeningIdentityCard.vue";
import RequirementDrawer from "@/components/files/RequirementDrawer.vue";
import CertificationHistory from "@/components/files/CertificationHistory.vue";
import DocumentPreview from "@/components/DocumentPreview.vue";
import SlideOver from "@/components/SlideOver.vue";
import SubjectFile from "@/components/files/SubjectFile.vue";
import type { RequirementRow } from "@/components/files/requirementRow";
import { usePaperDrop } from "@/components/files/usePaperDrop";
import type { FileSubject } from "@/components/files/fileSubject";
import { useExportDocument } from "@/composables/useDqExports";
import { useDriverDropItems } from "@/composables/useFileDropItems";
import { openPdf } from "@/lib/documentDownload";
import { useOrgToday } from "@/composables/useOrgTimezone";

const orgToday = useOrgToday();

/**
 * One driver's §391.51 file (DQ redesign, D-DQ7).
 *
 * A page, not a drawer: eighteen requirements, their documents and their history is a workspace. Not
 * a new nav section — the detail view of a list that already exists, the same move Loads made.
 *
 * Drawn by `SubjectFile`, the one file layout a truck and a trailer share (DRIVER-PAGE-REDESIGN-PLAN
 * §5, Q-DP1 (a), owner 2026-12-05): every paper as a card in its folder, one summary line, the table
 * one click away. D-DQ8's "short when clean" (tiles, attention-only table) gave way to "the whole
 * file, always" — the urgency moved to the summary line and each card's badge, and DP4 puts the top
 * items in the page's Needs attention card. This section keeps what is a DRIVER's: its five reads,
 * restricted evidence per reader, the stamped release (D-BD10) and the full-SSN application.
 */
/** D1: a SECTION of the driver detail page, not a page — the host passes the driver id. */
const props = defineProps<{ driverId: string }>();
const session = useSessionStore();
const toast = useToastStore();
const driverId = computed(() => props.driverId);
/** This driver as a file subject — what the shared file components take (UNIT-FILES-PLAN UF0). */
const fileSubject = computed<FileSubject>(() => ({ type: "driver", id: props.driverId }));

const driverQ = useDriverQuery(driverId);
const subjectType = ref("driver");
const certsQ = useCertificationsQuery(subjectType, driverId);
const recordsQ = useQualificationRecordsQuery(driverId);
const docsQ = useDocumentsQuery(subjectType, driverId);
// A Med-Stop violation's day reaches only a testing-record reader (the api redacts it); for them the
// return-to-duty item appears and stays missing until a record dated on or after it (§7A.15).
const holdQ = useDispatchHoldQuery(driverId);
const modules = useModulesQuery();

const loading = computed(
  () =>
    driverQ.isLoading.value ||
    certsQ.isLoading.value ||
    recordsQ.isLoading.value ||
    docsQ.isLoading.value ||
    holdQ.isLoading.value ||
    modules.isLoading.value,
);
const retrying = computed(
  () =>
    driverQ.isFetching.value ||
    certsQ.isFetching.value ||
    recordsQ.isFetching.value ||
    docsQ.isFetching.value ||
    holdQ.isFetching.value ||
    modules.isFetching.value,
);
const errorMessage = computed<string | null>(() => {
  const failed = [driverQ, certsQ, recordsQ, docsQ, holdQ, modules].find((q) => q.isError.value);
  return failed ? "Could not load the qualification file." : null;
});
function retry(): void {
  void driverQ.refetch();
  void certsQ.refetch();
  void recordsQ.refetch();
  void docsQ.refetch();
  void holdQ.refetch();
  void modules.refetch();
}

// A computed, so it is the carrier's day once the zone loads rather than the fallback's at setup.
const today = computed(() => orgToday());

const file = computed(() =>
  buildDqFile({
    today: today.value,
    includeHazmat: moduleEnabled(modules.data.value ?? null, "hazmatguard"),
    // §391.51(b)(8) applies to non-CDL drivers only (D8) — same derivation the overview uses,
    // so the fleet queue and this page cannot disagree about the registry note.
    hasCdl: Boolean(driverQ.data.value?.cdl_number),
    // §40.25(j) (0237). Without this the file would never show the requirement, and the paperwork
    // that lifts a dispatch block would have nowhere to be filed from.
    returnToDutyRequired: driverQ.data.value?.return_to_duty_required === true,
    returnToDutyViolationOn: holdQ.data.value?.violationOn ?? null,
    certs: (certsQ.data.value ?? []).map((c) => ({
      kind: c.kind,
      qualifier: c.qualifier,
      trainingType: c.training_type,
      issuedAt: c.issued_at,
      expiresAt: c.expires_at,
      documentId: c.document_id,
    })),
    records: (recordsQ.data.value ?? []).map((r) => ({
      kind: r.kind,
      occurredOn: r.occurred_on,
      coversUntil: r.covers_until,
      documentId: r.document_id,
    })),
    documents: (docsQ.data.value ?? []).map((d) => ({ id: d.id, kind: d.kind })),
  }),
);


// The requirement list's state lives in the URL (D-US2), so Back from a document returns to the
// same narrowed list. Scoped `dq.`: this section shares the driver page's route with the page's own
// `?section=` and with the other sections' lists, and an unscoped `?search=` would be theirs too.

const docById = computed(() => {
  const m = new Map<string, DocumentRow>();
  for (const d of docsQ.data.value ?? []) if (d.url) m.set(d.id, d);
  return m;
});

// ── the viewer (B6): thumb in the cell, normalized in the modal, original only on Download ───────
const previewDocId = ref<string | null>(null);
const previewLabel = ref("");
const previewDoc = computed(() =>
  previewDocId.value ? (docById.value.get(previewDocId.value) ?? null) : null,
);
/** Q-AM20 (a): the signed application with all nine digits, for "See the full SSN" — a new tab, never cached. */
const openingFull = ref(false);
async function openFullSsn(documentId: string): Promise<void> {
  openingFull.value = true;
  try {
    await openPdf(`/api/recruitment/filed-applications/${encodeURIComponent(documentId)}/full-ssn.pdf`);
  } catch (e) {
    toast.error("Could not open it", e instanceof Error ? e.message : undefined);
  } finally {
    openingFull.value = false;
  }
}

function openPreview(row: { documentId: string | null; label: string }): void {
  if (!row.documentId) return;
  previewDocId.value = row.documentId;
  previewLabel.value = row.label;
}

type Row = RequirementRow;
const toRow = (i: DqFileItem): Row => {
  const doc = i.documentId ? docById.value.get(i.documentId) : undefined;
  return {
    key: i.spec.key,
    label: i.spec.label,
    group: i.spec.group,
    state: i.state,
    evidenceDate: i.evidenceDate,
    goodUntil: i.goodUntil,
    expiryUnknown: i.expiryUnknown,
    documentId: i.documentId,
    documentUrl: doc?.url ?? null,
    // An image falls back to its original until the derive job runs; a PDF never does — an <img> of a
    // PDF is a broken picture — so a PDF shows its page-1 thumb once it exists (D-UF10), else "View".
    documentThumbUrl: doc?.thumbUrl ?? (doc?.contentType.startsWith("image/") ? doc.url : null) ?? null,
    documentIsImage: doc?.contentType.startsWith("image/") ?? false,
    // "restricted from THIS reader", not "restricted in general" — after auth.ts's split a
    // recruiter may read a previous-employer response while a dispatcher may not, so the flag
    // has to be resolved per reader here rather than re-gated in the table.
    restricted: i.spec.evidenceKinds.some((k) => !session.canReadKind(k)),
    advisory: i.spec.advisory === true,
    note: noScanNote(i),
  };
};

/**
 * DRIVER-ROSTER-PLAN §6 Q6, answered 2026-11-06: a requirement whose date is on file with no scan
 * behind it KEEPS its state (the date is a fact — a synced CDL expiry is the licence's real expiry)
 * and says what is missing, the way a truck's file says "Date only, no paper" (UNIT-FILES-PLAN D-UF3).
 * One rule for both files. Demoting it to `missing` instead would turn all 183 Silvicom drivers'
 * files (none has a scanned paper, measured 2026-11-05) to blocked in the attention queue, the File
 * filter and the expiry alerts before the paper intake the owner has scheduled, and §391.51 asks for
 * the paper, not for the dispatch block that state would imply.
 *
 * Not said to a reader the scan is withheld from (`restricted`): the API drops restricted papers from
 * their list, so "no scan" would be this reader's blind spot reported as the file's gap.
 */
function noScanNote(i: DqFileItem): string | null {
  if (i.state === "missing" || i.documentId) return null;
  if (i.spec.evidenceKinds.some((k) => !session.canReadKind(k))) return null;
  return "Date on file, no scan";
}

const rows = computed<Row[]>(() => file.value.items.map(toRow));

// ── releasing a document (D-BD10) ─────────────────────────────────────────────────────
//
// Internal sharing is ACCESS, not attachment: dispatch can already open this page, so "dispatch
// needs the CDL" is answered by a link. This is the outward case — a broker or shipper who has no
// login — and what makes it safe to send is the stamp: driver, requirement, validity, who released
// it, so a page that surfaces in somebody's inbox six months later can still be traced.
const exportDoc = useExportDocument();
const releasing = ref<string | null>(null);

const slug = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

async function release(row: Row): Promise<void> {
  releasing.value = row.key;
  try {
    await exportDoc.mutateAsync({
      driverId: driverId.value,
      requirementKey: row.key,
      asAt: null,
      filename: `${slug(driverQ.data.value?.full_name ?? "driver")}-${slug(row.label)}-${today.value}.pdf`,
    });
    toast.success("Document released", "It is stamped with today's date and this driver's name.");
  } catch (e) {
    toast.error("Could not release the document", e instanceof Error ? e.message : undefined);
  }
  releasing.value = null;
}


// ── the drawer ────────────────────────────────────────────────────────────────────────
const openKey = ref<string | null>(null);
const presetDoc = ref<{ id: string; name: string } | null>(null);
function closeDrawer(): void {
  openKey.value = null;
  presetDoc.value = null;
}

// ── drop first, classify after (D-DQ10) ──────────────────────────────────────────────
// What a dropped scan can prove — the same derivation the fleet table's upload dialog uses.
const dropItems = useDriverDropItems(driverId);

/**
 * Filing the scan is half the job: the requirement only counts as on file once its dates are
 * recorded (buildDqFile reads certifications and records, not the document registry). The old flow
 * stopped after the upload, so the row stayed "missing" and the upload looked broken. Now the
 * requirement drawer opens with the scan already attached, asking only for the dates.
 */
function onFiled(payload: { documentId: string; name: string; key: string }): void {
  uploadOpen.value = false;
  presetDoc.value = { id: payload.documentId, name: payload.name };
  openKey.value = payload.key;
}
const droppable = computed(() => new Set(dropItems.value.map((i) => i.key)));
/** A scan dropped on one paper's card: upload it as that item, then record its dates (§5). */
const { uploadingKey, dropPaper } = usePaperDrop(() => fileSubject.value, () => dropItems.value);
async function onDrop(payload: { key: string; file: File }): Promise<void> {
  const filed = await dropPaper(payload);
  if (filed) onFiled(filed);
}
/** "Upload a paper": the drop-first card (D-DQ10) behind a button, as on a truck's file. */
const uploadOpen = ref(false);
</script>

<template>
  <div class="space-y-6">

    <!-- Above the file on purpose: a driver with no date of birth cannot be screened at all, which is
         upstream of every paper below (PSP-PLAN.md P0). Moves to the Overview tab in DP5 (D-DP7). -->
    <ScreeningIdentityCard :driver="driverQ.data.value ?? null" />

    <SubjectFile
      :rows="rows"
      :group-labels="DQ_GROUP_LABELS"
      :loading="loading"
      :error="errorMessage"
      :retrying="retrying"
      :can-manage="session.can('roster')"
      :releasable="true"
      :releasing-key="releasing"
      :uploading-key="uploadingKey"
      :droppable="droppable"
      query-prefix="dq"
      empty-text="Nothing on file yet."
      @retry="retry"
      @open="openKey = $event"
      @preview="openPreview"
      @release="release"
      @drop="onDrop"
    >
      <template v-if="session.can('roster')" #actions>
        <BaseButton variant="secondary" size="sm" @click="uploadOpen = true">
          <AppIcon :icon="ArrowUpTrayIcon" class="size-4" aria-hidden="true" />
          Upload a paper
        </BaseButton>
      </template>
    </SubjectFile>

    <SlideOver :open="uploadOpen" size="lg" title="Upload a paper" @close="uploadOpen = false">
      <DocumentDropCard v-if="uploadOpen" :subject="fileSubject" :items="dropItems" @filed="onFiled" />
    </SlideOver>

    <CertificationHistory :subject="fileSubject" />

    <RequirementDrawer
      :open="openKey !== null"
      :subject="fileSubject"
      :specs="DQ_ITEMS"
      :item-key="openKey"
      :preset-document="presetDoc"
      @close="closeDrawer"
    />

    <DocumentPreview
      :open="previewDoc !== null"
      :label="previewLabel"
      :doc="previewDoc"
      @close="previewDocId = null"
    >
      <!-- Q-AM20 (a): the stored application prints the SSN's last four; a holder of "See the full SSN"
           opens it with all nine, drawn on demand and never stored (the API audits every one). -->
      <template v-if="previewDoc?.kind === 'employment_application' && session.hasPermission(FULL_SSN_PERMISSION)" #actions>
        <BaseButton variant="ghost" :disabled="openingFull" @click="openFullSsn(previewDoc.id)">
          {{ openingFull ? "Opening…" : "Open with the full SSN" }}
        </BaseButton>
      </template>
    </DocumentPreview>
  </div>
</template>
