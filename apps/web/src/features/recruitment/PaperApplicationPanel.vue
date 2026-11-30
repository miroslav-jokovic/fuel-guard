<script setup lang="ts">
import { computed, ref } from "vue";
import { acceptFor, DOCUMENT_CONTENT_TYPES } from "@silvicom/shared";
import { AppButton as BaseButton, AppDateField, AppFormField as FormField } from "@silvicom/ui";
import FileDropzone from "@/components/ui/FileDropzone.vue";
import { formatDate } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import type { ApplicationInvitation } from "@/features/recruitment/useApplicationInvites";
import { useRecordPaperApplication } from "@/features/recruitment/usePaperApplication";

/**
 * "Signed on paper" — the office uploads the applicant's application signed in ink (ADD-AND-SEND-PLAN.md
 * AS-5, D-AS3, D-AS6). The scan IS the evidence: it marks the application sent, filled in, approved and signed
 * (D-AS14), files it in the DQ file, and the applicant's link stops asking for the form (D-AS7).
 *
 * A paper is a scan only — its answers are not typed in (D-AS6). Uploading again replaces the copy the
 * checklist points at; the earlier one stays in the driver's file.
 */
const props = defineProps<{ invitation: ApplicationInvitation }>();
const toast = useToastStore();
const record = useRecordPaperApplication();

const signedOn = ref("");
const scan = ref<File | null>(null);
const replacing = ref(false);
const onFile = computed(() => props.invitation.paper_application_recorded_at ?? null);
const ready = computed(() => signedOn.value !== "" && scan.value !== null);
const uploadAccept = acceptFor(DOCUMENT_CONTENT_TYPES);

async function save(): Promise<void> {
  if (!scan.value) return;
  try {
    await record.mutateAsync({ driverId: props.invitation.driver_id, signedOn: signedOn.value, file: scan.value });
    toast.success("Paper application recorded");
    signedOn.value = "";
    scan.value = null;
    replacing.value = false;
  } catch (e) {
    toast.error("Could not record the paper application", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <div class="space-y-3" data-paper-application>
    <div>
      <h4 class="text-sm font-semibold text-ink">Signed on paper</h4>
      <p v-if="onFile" class="mt-1 text-sm text-ink-muted">
        Their signed paper application was uploaded {{ formatDate(onFile) }}. The application steps are done, and
        their link no longer asks for the form.
      </p>
      <p v-else class="mt-1 text-sm text-ink-muted">
        Did they fill in and sign the application on paper? Upload the scan. It counts as their application, and
        their link stops asking for the form.
      </p>
    </div>
    <BaseButton v-if="onFile && !replacing" size="sm" @click="replacing = true">Upload a better copy</BaseButton>
    <template v-else>
      <FormField v-slot="{ id }" label="Date they signed">
        <AppDateField :id="id" v-model="signedOn" />
      </FormField>
      <FileDropzone
        :accept="uploadAccept"
        :busy="record.isPending.value"
        busy-label="Uploading…"
        :label="scan ? scan.name : 'Drag & drop the signed application'"
        hint="PDF or photos of every page in one file. Stored privately in the driver's file."
        @files="scan = $event[0] ?? null"
      />
      <BaseButton variant="primary" size="sm" :disabled="!ready || record.isPending.value" data-paper-application-save @click="save">
        Upload paper application
      </BaseButton>
    </template>
  </div>
</template>
