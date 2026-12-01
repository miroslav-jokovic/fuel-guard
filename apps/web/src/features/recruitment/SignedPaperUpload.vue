<script setup lang="ts">
import { computed, ref } from "vue";
import { acceptFor, DOCUMENT_CONTENT_TYPES } from "@silvicom/shared";
import { AppButton as BaseButton, AppDateField, AppFormField as FormField } from "@silvicom/ui";
import FileDropzone from "@/components/ui/FileDropzone.vue";
import { useToastStore } from "@/stores/toast";
import { useRecordSignedPaper, type SignedPaper } from "@/features/recruitment/usePaperApplication";

/**
 * The upload form for a paper the applicant signed in ink (AS-5): the date written on it, the scan, one button.
 * Shared by the application (`PaperApplicationPanel`) and the handbook (`HandbookPanel`), which say around it
 * what the upload does; this says only how.
 */
const props = defineProps<{ paper: SignedPaper; driverId: string; dropLabel: string; buttonLabel: string; doneToast: string }>();
const emit = defineEmits<{ saved: [] }>();
const toast = useToastStore();
const record = useRecordSignedPaper(props.paper);

const signedOn = ref("");
const scan = ref<File | null>(null);
const ready = computed(() => signedOn.value !== "" && scan.value !== null);
const uploadAccept = acceptFor(DOCUMENT_CONTENT_TYPES);

async function save(): Promise<void> {
  if (!scan.value) return;
  try {
    await record.mutateAsync({ driverId: props.driverId, signedOn: signedOn.value, file: scan.value });
    toast.success(props.doneToast);
    signedOn.value = "";
    scan.value = null;
    emit("saved");
  } catch (e) {
    toast.error("Could not record the paper", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <div class="space-y-3">
    <FormField v-slot="{ id }" label="Date they signed">
      <AppDateField :id="id" v-model="signedOn" />
    </FormField>
    <FileDropzone
      :accept="uploadAccept"
      :busy="record.isPending.value"
      busy-label="Uploading…"
      :label="scan ? scan.name : dropLabel"
      hint="PDF or photos of every page in one file. Stored privately in the driver's file."
      @files="scan = $event[0] ?? null"
    />
    <BaseButton variant="primary" size="sm" :disabled="!ready || record.isPending.value" data-signed-paper-save @click="save">
      {{ buttonLabel }}
    </BaseButton>
  </div>
</template>
