<script setup lang="ts">
import { computed, ref } from "vue";
import { AppButton as BaseButton } from "@silvicom/ui";
import { formatDate } from "@/lib/format";
import type { ApplicationInvitation } from "@/features/recruitment/useApplicationInvites";
import SignedPaperUpload from "@/features/recruitment/SignedPaperUpload.vue";

/**
 * "Signed on paper" — the office uploads the applicant's application signed in ink (ADD-AND-SEND-PLAN.md
 * AS-5, D-AS3, D-AS6). The scan IS the evidence: it marks the application sent, filled in, approved and signed
 * (D-AS14), files it in the DQ file, and the applicant's link stops asking for the form (D-AS7).
 *
 * A paper is a scan only — its answers are not typed in (D-AS6). Uploading again replaces the copy the
 * checklist points at; the earlier one stays in the driver's file.
 */
const props = defineProps<{ invitation: ApplicationInvitation }>();
const replacing = ref(false);
const onFile = computed(() => props.invitation.paper_application_recorded_at ?? null);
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
    <SignedPaperUpload
      v-else
      paper="application"
      :driver-id="invitation.driver_id"
      drop-label="Drag & drop the signed application"
      button-label="Upload paper application"
      done-toast="Paper application recorded"
      @saved="replacing = false"
    />
  </div>
</template>
