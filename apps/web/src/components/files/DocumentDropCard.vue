<script setup lang="ts">
import { acceptFor, DOCUMENT_CONTENT_TYPES } from "@silvicom/shared";
import { computed, ref, watch } from "vue";
import { AppIcon } from "@silvicom/ui";
import { ArrowUpTrayIcon } from "@silvicom/ui/icons";
import { AppCard as BaseCard } from "@silvicom/ui";
import { AppButton as BaseButton } from "@silvicom/ui";
import { AppCombobox as ComboSelect } from "@silvicom/ui";
import { AppFormField as FormField } from "@silvicom/ui";
import FileDropzone from "@/components/ui/FileDropzone.vue";
import { useToastStore } from "@/stores/toast";
import { useUploadDocument } from "@/composables/useCompliance";
import type { FileSubject } from "./fileSubject";

/**
 * Drop first, classify after (D-DQ10). The scan usually arrives before the data entry, so the card
 * takes the file, asks what it proves, uploads — and then hands off to the parent, because filing
 * the scan is HALF the job: the requirement only counts once its dates are recorded. The parent
 * opens the requirement drawer with the uploaded scan already attached.
 */
const props = defineProps<{
  subject: FileSubject;
  /** The subject's requirements — what a dropped scan can prove. */
  items: Array<{ key: string; label: string; evidenceKind: string }>;
  /**
   * A file already dropped somewhere else — a list's File cell (DQ-FILE-COLUMN). The card opens on
   * the "What does it prove?" step with it, so the reader does not drop the same scan twice.
   */
  initialFile?: File | null;
}>();
const emit = defineEmits<{ filed: [payload: { documentId: string; name: string; key: string }] }>();

const toast = useToastStore();
const upload = useUploadDocument();

const dropped = ref<File | null>(props.initialFile ?? null);
watch(() => props.initialFile, (f) => (dropped.value = f ?? null));
const dropKind = ref("");
const dropOptions = computed(() => props.items.map((i) => ({ value: i.key, label: i.label })));

async function fileDropped(): Promise<void> {
  const chosen = dropped.value;
  const item = props.items.find((i) => i.key === dropKind.value);
  // An office person keeps no scans (0710); no page offers them a drop card, and the guard says so to the types.
  if (!chosen || !item || props.subject.type === "user") return;
  try {
    const res = await upload.mutateAsync({
      subjectType: props.subject.type,
      subjectId: props.subject.id,
      kind: item.evidenceKind as Parameters<typeof upload.mutateAsync>[0]["kind"],
      file: chosen,
    });
    toast.success("Document filed", `Now record the dates so the ${item.label.toLowerCase()} counts.`);
    emit("filed", { documentId: res.documentId, name: chosen.name, key: item.key });
    dropped.value = null;
    dropKind.value = "";
  } catch (e) {
    toast.error("Could not file the document", e instanceof Error ? e.message : undefined);
  }
}

/** What this upload takes, by mime and by every extension it is saved under (a Google Voice `.jfif` is a JPEG). */
const uploadAccept = acceptFor(DOCUMENT_CONTENT_TYPES);
</script>

<template>
  <BaseCard>
    <h3 class="text-sm font-semibold text-ink">Drop a document</h3>
    <p class="mt-1 text-sm text-ink-muted">
      The scan usually arrives before the data entry. Drop it here and say what it proves.
    </p>
    <div class="mt-3 space-y-4">
      <FileDropzone
        :accept="uploadAccept"
        :busy="upload.isPending.value"
        busy-label="Uploading…"
        :label="dropped ? dropped.name : 'Drag & drop a scan here'"
        hint="PDF or photo."
        @files="dropped = $event[0] ?? null"
      />
      <div v-if="dropped" class="flex flex-wrap items-end gap-3">
        <FormField v-slot="{ id }" label="What does it prove?" class="min-w-[16rem] flex-1">
          <ComboSelect
            :id="id"
            v-model="dropKind"
            :options="dropOptions"
            placeholder="Choose a requirement…"
          />
        </FormField>
        <BaseButton
          variant="primary"
          :disabled="!dropKind || upload.isPending.value"
          @click="fileDropped"
        >
          <AppIcon :icon="ArrowUpTrayIcon" class="size-4" aria-hidden="true" />
          {{ upload.isPending.value ? "Uploading…" : "File it" }}
        </BaseButton>
      </div>
    </div>
  </BaseCard>
</template>
