<script setup lang="ts">
import { computed } from "vue";
import { DRIVER_CONSENT_PROGRESS_LABELS, DRIVER_CONSENT_PROGRESS_TONES, type DriverConsentRosterRow } from "@silvicom/shared";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { formatDate } from "@/lib/format";

/**
 * One driver's consent on the Drivers list (ORC-CN4): the badge, and one line under it with what the caller needs —
 * what they agreed to and how, or when the form was opened or emailed. Absent row = not read yet, a dash.
 */
const props = defineProps<{ row: DriverConsentRosterRow | undefined }>();

const line = computed(() => {
  const r = props.row;
  if (!r) return null;
  if (r.progress === "agreed") {
    const what = [r.texts === "granted" && "Texts", r.calls === "granted" && "Calls"].filter(Boolean).join(" · ");
    if (r.agreedBy === "form" && r.signedAt) return `${what} · signed ${formatDate(r.signedAt)}`;
    return r.agreedBy === "attested" ? `${what} · company driver, on file` : `${what} · by phone`;
  }
  if (r.progress === "opened" && r.openedAt) return `Opened ${formatDate(r.openedAt)}`;
  if (r.progress === "sent" && r.sentAt) return `Emailed ${formatDate(r.sentAt)}`;
  return null;
});
</script>

<template>
  <div v-if="row" class="space-y-0.5" data-test="roster-consent">
    <span :class="[BADGE_BASE, toneClass(DRIVER_CONSENT_PROGRESS_TONES[row.progress])]">{{ DRIVER_CONSENT_PROGRESS_LABELS[row.progress] }}</span>
    <div v-if="line" class="text-xs text-ink-muted">{{ line }}</div>
  </div>
  <span v-else class="text-ink-tertiary">—</span>
</template>
