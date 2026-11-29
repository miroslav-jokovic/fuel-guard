<script setup lang="ts">
import { computed, toRef } from "vue";
import { AppIconButton, QueryState } from "@silvicom/ui";
import { XMarkIcon } from "@silvicom/ui/icons";
import { useFollowUpDetailQuery } from "./useFollowUps";
import FollowUpDecision from "./FollowUpDecision.vue";
import FollowUpDetailBody from "./FollowUpDetailBody.vue";

/**
 * One follow-up beside the list — the page's detail in TWO panes (WARNING-DESK-V2-PLAN D-WD31): non-modal,
 * the list still clickable, `j`/`k` walking it (`ListDetailLayout`). The same body as the drawer, with the
 * drawer's anatomy (contract §6.1) drawn inline: a header with the title and Close, a body that scrolls,
 * and "Record what you did" pinned at the pane's foot (D-WD33).
 */
const props = defineProps<{ id: string }>();
const emit = defineEmits<{ close: [] }>();

const { data, isLoading, isError, error, isFetching, refetch } = useFollowUpDetailQuery(toRef(props, "id"));
const line = computed(() => data.value?.line ?? null);
const canRecord = computed(() => Boolean(data.value?.canAct && line.value && line.value.status !== "closed"));
</script>

<template>
  <div class="flex min-h-full flex-col" data-test="follow-up-pane">
    <div class="flex items-start justify-between gap-4 border-b border-edge px-4 py-4 sm:px-6">
      <h2 class="min-w-0 text-lg font-semibold text-ink">{{ line?.ruleLabel ?? "Follow-up" }}</h2>
      <AppIconButton :icon="XMarkIcon" label="Close follow-up" class="-mr-2 shrink-0" @click="emit('close')" />
    </div>
    <div class="flex-1 px-4 py-6 sm:px-6">
      <QueryState
        :loading="isLoading"
        :error="isError ? error : null"
        :retrying="isFetching"
        loading-text="Loading the follow-up…"
        error-text="Could not load this follow-up."
        @retry="refetch()"
      >
        <FollowUpDetailBody v-if="data" :detail="data" />
      </QueryState>
    </div>
    <div v-if="canRecord && line" class="sticky bottom-0 border-t border-edge bg-surface px-4 py-4 sm:px-6" data-test="pane-footer">
      <FollowUpDecision :lines="[line]" @closed="emit('close')" />
    </div>
  </div>
</template>
