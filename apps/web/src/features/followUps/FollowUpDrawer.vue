<script setup lang="ts">
import { computed, toRef } from "vue";
import { QueryState } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import { useFollowUpDetailQuery } from "./useFollowUps";
import FollowUpDecision from "./FollowUpDecision.vue";
import FollowUpDetailBody from "./FollowUpDetailBody.vue";

/**
 * One follow-up in a drawer — the page's detail in ONE pane (WARNING-DESK-V2-PLAN D-WD31): below 840 px
 * of content the list stays where it was and this opens over it, the whole screen on a phone (D-WD32).
 * In the docked column (from a 1280 px window) `FollowUpPane` draws the same body inline. What it says is `FollowUpDetailBody`'s; what a
 * person records is `FollowUpDecision`, in the drawer's pinned footer (D-WD33, contract §6.2).
 */
const props = defineProps<{ id: string | null }>();
const emit = defineEmits<{ close: [] }>();

const { data, isLoading, isError, error, isFetching, refetch } = useFollowUpDetailQuery(toRef(props, "id"));
const line = computed(() => data.value?.line ?? null);
const canRecord = computed(() => Boolean(data.value?.canAct && line.value && line.value.status !== "closed"));
const title = computed(() => line.value?.ruleLabel ?? "Follow-up");
</script>

<template>
  <SlideOver :open="id !== null" :title="title" size="lg" @close="emit('close')">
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
    <template v-if="canRecord && line" #footer>
      <FollowUpDecision :lines="[line]" @closed="emit('close')" />
    </template>
  </SlideOver>
</template>
