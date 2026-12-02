<script setup lang="ts">
import { computed, ref } from "vue";
import {
  AppButton as BaseButton,
  AppCard as BaseCard,
  AppFormField as FormField,
  AppIcon,
  AppSelect,
  QueryState,
} from "@silvicom/ui";
import { EyeIcon } from "@silvicom/ui/icons";
import {
  APPLICANT_DOCUMENT_OFFICE_LABELS,
  APPLICANT_DOCUMENT_SLOTS,
  DQ_KIND_LABELS,
  formatDisplayDate,
  type ApplicantDocument,
  type PromotedCaptureSlot,
} from "@silvicom/shared";
import FileDropzone from "@/components/ui/FileDropzone.vue";
import DocumentPreview from "@/components/DocumentPreview.vue";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { pickImageFile } from "@/lib/filePicker";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import { useApplicantDocumentsQuery, useFileApplicantPhoto, useUploadApplicantDocument } from "@/features/recruitment/useApplicantDocuments";

/**
 * The applicant's documents on their record, and the office's upload (HIRING-WORKFLOW-AUDIT-2026-10-31
 * §3.5/§4.7, §9 P9).
 *
 * The audit found the office had no upload on the applicant record — `useUploadDocument` was mounted
 * only on the driver page, behind a route a recruiter cannot write. This section lists what the applicant
 * sent (still on the link, or filed) and what the office added, each row saying which, and files a new
 * paper for this driver through the recruitment door, by drag-and-drop or the phone's camera. "What is
 * it?" is the applicant's own list (`APPLICANT_DOCUMENT_SLOTS`), so both sides file the same kinds.
 *
 * ⚠ Q-WF4: an SSN card or a passport is listed for every reader; its picture is opened only by a role
 * the API signs it for. The API withholds the URL — this section only says so in words.
 */
const props = defineProps<{ driverId: string }>();

const session = useSessionStore();
const toast = useToastStore();
const documentsQ = useApplicantDocumentsQuery(computed(() => props.driverId));
const upload = useUploadApplicantDocument();

/** SP5: the org's own answer for the section the door answers to (`requireSection("recruitment")`). */
const canAdd = computed(() => session.can("recruitment"));

const SLOT_OPTIONS = APPLICANT_DOCUMENT_SLOTS.map((value) => ({ value, label: APPLICANT_DOCUMENT_OFFICE_LABELS[value] }));
const slot = ref<PromotedCaptureSlot | null>(null);
/** The add form is open (Applicants redesign, 2026-12-01). It closes itself once a document is on file. */
const adding = ref(false);

// A row with no slot is a paper the packet filed — the signed policy (§15.2) — named as the driver's file names it.
const labelOf = (d: ApplicantDocument): string =>
  d.slot ? (APPLICANT_DOCUMENT_OFFICE_LABELS[d.slot as PromotedCaptureSlot] ?? d.kind) : (DQ_KIND_LABELS[d.kind] ?? d.kind);
const isImage = (d: ApplicantDocument): boolean => d.contentType.startsWith("image/");

/**
 * The sanctioned viewer (`DocumentPreview`), as the truck's and trailer's file opens a paper — in a
 * modal beside the record, never a new browser tab. "Download original" goes through this section's own
 * door, which serves a paper still in the link's staging bucket as well as a filed one.
 */
const previewId = ref<string | null>(null);
const previewDoc = computed(() => (documentsQ.data.value ?? []).find((d) => d.id === previewId.value && d.url) ?? null);
const previewLabel = computed(() => (previewDoc.value ? labelOf(previewDoc.value) : ""));
const previewDownloadPath = computed(() =>
  previewDoc.value ? `/api/recruitment/applicants/${props.driverId}/documents/${previewDoc.value.id}/download` : null,
);

async function add(files: File[]): Promise<void> {
  const file = files[0];
  if (!file || !slot.value) return;
  try {
    await upload.mutateAsync({ driverId: props.driverId, slot: slot.value, file });
    toast.success("Document added", `${APPLICANT_DOCUMENT_OFFICE_LABELS[slot.value]} is on file.`);
    slot.value = null;
    adding.value = false;
  } catch (e) {
    toast.error("Could not add the document", e instanceof Error ? e.message : "Try again.");
  }
}

/**
 * Q-AM19 stage 3 (0609): a photograph the applicant sent after their application was filed. Nothing files
 * it but the office — the link only stages it — so its row says it is waiting and offers the one press.
 */
const fileIt = useFileApplicantPhoto();
async function file(d: ApplicantDocument): Promise<void> {
  try {
    await fileIt.mutateAsync({ driverId: props.driverId, captureId: d.id });
    toast.success("Filed", `${labelOf(d)} is in the driver's file.`);
  } catch (e) {
    toast.error("Could not file it", e instanceof Error ? e.message : "Try again.");
  }
}

/** A phone's camera, from the record itself — the office photographs a card the applicant brought in. */
async function photograph(): Promise<void> {
  const file = await pickImageFile("image/*", "environment");
  if (file) await add([file]);
}
</script>

<template>
  <BaseCard>
    <!-- "Add a document" is a button that opens the form, as every other "Add" in the app is: a "What is
         it?" dropdown above the list read as a filter, not as the way to add (Applicants redesign, 2026-12-01). -->
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div>
        <h3 class="text-sm font-semibold text-ink">Documents</h3>
        <p class="mt-1 max-w-2xl text-sm text-ink-muted">
          What the applicant sent from their link, and papers the office adds. Each is filed in the driver's file;
          a photo that arrives after the application is filed waits here for you to file it.
        </p>
      </div>
      <BaseButton v-if="canAdd && !adding" variant="secondary" data-documents-add-open @click="adding = true">Add a document</BaseButton>
    </div>

    <div v-if="canAdd && adding" class="mt-4 space-y-3 rounded-surface bg-surface-muted p-4" data-documents-add>
      <FormField v-slot="{ id }" label="What is it?">
        <AppSelect :id="id" v-model="slot" :options="SLOT_OPTIONS" placeholder="Choose the document" />
      </FormField>
      <template v-if="slot">
        <FileDropzone
          accept="image/*,application/pdf"
          label="Drag a photo or a PDF here, or choose one"
          :busy="upload.isPending.value"
          busy-label="Adding…"
          @files="add"
        />
        <BaseButton variant="secondary" :disabled="upload.isPending.value" @click="photograph">
          Take a photo
        </BaseButton>
      </template>
      <div class="flex justify-end">
        <BaseButton variant="ghost" :disabled="upload.isPending.value" @click="adding = false; slot = null">Cancel</BaseButton>
      </div>
    </div>

    <div class="mt-4">
      <QueryState
        :loading="documentsQ.isLoading.value"
        :error="documentsQ.isError.value ? documentsQ.error.value : null"
        :retrying="documentsQ.isFetching.value"
        loading-text="Loading the documents…"
        error-text="Could not load this applicant's documents."
        compact
        @retry="documentsQ.refetch()"
      >
        <p v-if="(documentsQ.data.value ?? []).length === 0" class="text-sm text-ink-muted">
          No documents yet. The applicant can send them from their link, or you can add one.
        </p>
        <ul v-else class="divide-y divide-edge">
          <li
            v-for="d in documentsQ.data.value"
            :key="d.id"
            class="flex flex-wrap items-center gap-3 py-3"
            :data-document="d.id"
          >
            <BaseButton
              v-if="d.url && isImage(d)"
              variant="ghost"
              class="inline-block shrink-0 p-0"
              :aria-label="`View ${labelOf(d)}`"
              @click="previewId = d.id"
            >
              <img
                :src="d.url"
                alt=""
                loading="lazy"
                class="h-12 w-16 rounded-detail object-cover ring-1 ring-inset ring-edge"
              />
            </BaseButton>
            <div class="min-w-0 flex-1">
              <p class="text-sm font-medium text-ink">{{ labelOf(d) }}</p>
              <p class="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                <span :class="[BADGE_BASE, toneClass(d.source === 'applicant' ? 'info' : 'neutral')]">
                  {{ d.source === "applicant" ? "Sent by applicant" : `Added by ${d.addedBy ?? "the office"}` }}
                </span>
                <span>{{ formatDisplayDate(d.at) }}</span>
                <span v-if="d.contentType === 'application/pdf'">PDF</span>
                <span v-if="d.staged && d.fileable" class="font-medium text-ink" data-document-waiting>Sent after filing — waiting for you to file it</span>
                <span v-else-if="d.staged">Filed when the applicant finishes</span>
              </p>
            </div>
            <BaseButton
              v-if="d.url"
              variant="ghost"
              size="sm"
              class="px-0 font-medium text-link hover:text-link-hover"
              :aria-label="`View ${labelOf(d)}`"
              data-document-view
              @click="previewId = d.id"
            >
              <AppIcon :icon="EyeIcon" class="size-4" aria-hidden="true" />
              View
            </BaseButton>
            <!-- Capped and allowed to wrap: uncapped it took the row's width at 768–1024 px and squeezed the
                 document's name to ~60 px (Applicants audit, 2026-12-01). -->
            <p v-else-if="d.imageWithheld" class="max-w-56 shrink-0 text-xs text-ink-muted" data-image-withheld>
              Your role cannot open this picture. An administrator can change that in Settings → Permissions.
            </p>
            <!-- After the pair above, never between them (the v-if / v-else-if are one chain). -->
            <BaseButton
              v-if="d.fileable && canAdd"
              size="sm"
              variant="secondary"
              :disabled="fileIt.isPending.value"
              :aria-label="`File ${labelOf(d)} in the driver's file`"
              data-document-file
              @click="file(d)"
            >
              File it
            </BaseButton>
          </li>
        </ul>
      </QueryState>
    </div>

    <DocumentPreview
      :open="previewDoc !== null"
      :label="previewLabel"
      :doc="previewDoc"
      :download-path="previewDownloadPath"
      @close="previewId = null"
    />
  </BaseCard>
</template>
