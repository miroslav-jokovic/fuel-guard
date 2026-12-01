<script setup lang="ts">
import { ref } from "vue";
import type { AssistantAnswerDocument } from "@silvicom/shared";
import { AppIcon } from "@silvicom/ui";
import { ArrowDownTrayIcon, DocumentTextIcon } from "@silvicom/ui/icons";
import { apiFetch } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { useToastStore } from "@/stores/toast";

/**
 * The papers Ask 360 found (`find_documents`, owner 2026-12-01), one Download button each under the answer.
 *
 * Each button asks the SAME route a Files cell asks (`FileCell.vue`): `GET /api/compliance/documents/:id/
 * download`, in the person's own session. That route checks the paper again (`documentDownloadRefusal`),
 * writes the audit line and signs a five-minute URL with an attachment filename, so the chat holds no URL
 * and no file — a list of ids that are worth nothing to anyone the route would refuse.
 */
const props = defineProps<{ documents: readonly AssistantAnswerDocument[] }>();
const toast = useToastStore();
const busy = ref<string | null>(null);

async function download(d: AssistantAnswerDocument): Promise<void> {
  busy.value = d.id;
  try {
    const res = await apiFetch<{ url: string }>(`/api/compliance/documents/${d.id}/download`);
    if (!res.ok || !res.data) {
      toast.error("Could not download the document", res.error?.message);
      return;
    }
    window.location.assign(res.data.url);
  } finally {
    busy.value = null;
  }
}
</script>

<template>
  <ul v-if="props.documents.length" class="mt-2 space-y-1.5" aria-label="Documents found">
    <li
      v-for="d in props.documents"
      :key="d.id"
      class="flex items-center gap-2 rounded-control px-2 py-1.5 ring-1 ring-edge-subtle"
      data-test="assistant-document"
    >
      <AppIcon :icon="DocumentTextIcon" class="size-4 shrink-0 text-ink-tertiary" aria-hidden="true" />
      <span class="min-w-0 flex-1 text-xs">
        <span class="block truncate font-medium text-ink">{{ d.label }}</span>
        <span class="block truncate text-ink-tertiary">{{ d.subject }} · {{ formatDate(d.date) }}</span>
      </span>
      <button
        type="button"
        class="inline-flex shrink-0 items-center gap-1 rounded-control px-2 py-1 text-xs font-medium text-brand-700 ring-1 ring-edge-control transition-colors hover:bg-surface-subtle disabled:cursor-wait disabled:opacity-60"
        :disabled="busy === d.id"
        :aria-label="`Download ${d.label}, ${d.subject}`"
        @click="download(d)"
      >
        <AppIcon :icon="ArrowDownTrayIcon" class="size-3.5" aria-hidden="true" /> Download
      </button>
    </li>
  </ul>
</template>
