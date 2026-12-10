<script setup lang="ts">
import { computed } from "vue";
import { AppAvatar, AppButton as BaseButton } from "@silvicom/ui";
import type { PendingLine } from "./useChat";
import ChatBody from "./ChatBody.vue";

/**
 * A line you sent that the server has not confirmed ("Sending…"), or refused — which keeps its words,
 * with Retry, so nothing typed is ever lost (D-CHAT2's optimistic send). The same row shape as a
 * confirmed line (D-CHATUI4): it continues your run, and only its small print says it is not there yet.
 * It is a row the arrows walk over too (`data-chat-row`, D-CHATUI16), so Retry is a Tab away from it.
 */
const props = defineProps<{ line: PendingLine; first: boolean; viewerName: string; viewerId: string }>();
/** CH7: a line carrying files says how many, since their cards appear only once the server has it. */
const sending = computed(() => {
  const n = props.line.files.length;
  return n === 0 ? "Sending…" : `Sending ${n} ${n === 1 ? "file" : "files"}…`;
});
defineEmits<{ retry: [line: PendingLine] }>();
</script>

<template>
  <div
    class="flex gap-3 rounded-control px-2 focus:outline-none focus-visible:bg-surface-subtle"
    :class="first ? 'mt-3 py-1' : 'py-0.5'"
    tabindex="-1"
    data-chat-row
  >
    <div class="w-9 shrink-0"><AppAvatar v-if="first" :label="viewerName" :identity="viewerId" class="ml-auto" /></div>
    <div class="min-w-0 flex-1 text-sm">
      <div v-if="first" class="flex items-baseline gap-2"><span class="truncate font-semibold text-ink">{{ viewerName }}</span></div>
      <p class="whitespace-pre-wrap wrap-anywhere" :class="line.state === 'failed' ? 'text-ink' : 'text-ink-muted'"><ChatBody :body="line.body" viewer-id="" /></p>
      <p v-if="line.state === 'pending'" class="text-xs text-ink-tertiary">{{ sending }}</p>
      <p v-else class="flex flex-wrap items-center gap-x-2 text-xs wrap-anywhere text-danger-700" role="alert">
        Not sent — {{ line.error }}
        <BaseButton size="sm" variant="link" @click="$emit('retry', line)">Retry</BaseButton>
      </p>
    </div>
  </div>
</template>
