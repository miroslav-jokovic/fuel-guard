<script setup lang="ts">
import { ref, watch } from "vue";
import { AppButton as BaseButton } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import { useToastStore } from "@/stores/toast";
import TokenForm from "./TokenForm.vue";
import { newDraft, toRequestBody, type TokenDraft } from "./tokenDraft";
import { useAskForToken } from "./useApiAccess";
import type { Reach } from "./scopeGrid";

/**
 * "Request API access" (INTEGRATION-API-PLAN D-API19): any office member names the integration, the
 * company, what it will do and what it needs. It lands in the admin's Requests tab; nothing is issued
 * until an admin approves — so this write is not behind the password prompt, and the token, when it
 * exists, is shown to the admin, never sent by email.
 */
const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();

const toast = useToastStore();
const ask = useAskForToken();
const draft = ref<TokenDraft>(newDraft());
const form = ref<{ max: Reach | null } | null>(null);
const error = ref<string | null>(null);

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    draft.value = { ...newDraft(), preset: "readonly" };
    error.value = null;
  },
  { immediate: true },
);

async function submit(): Promise<void> {
  const built = toRequestBody(draft.value, form.value?.max ?? null);
  if (!built.ok) {
    error.value = built.error;
    return;
  }
  try {
    await ask.mutateAsync(built.body);
    toast.success("Request sent", "An administrator will approve or decline it.");
    emit("close");
  } catch (e) {
    error.value = e instanceof Error ? e.message : "Could not send the request";
  }
}
</script>

<template>
  <SlideOver :open="open" size="lg" title="Request API access" description="An administrator approves or declines it here." @close="emit('close')">
    <form id="ask-token" @submit.prevent="submit">
      <TokenForm ref="form" v-model="draft" mode="ask" :members="[]" />
      <p v-if="error" class="mt-4 text-sm text-danger-700" role="alert">{{ error }}</p>
    </form>
    <template #footer>
      <BaseButton :disabled="ask.isPending.value" @click="emit('close')">Cancel</BaseButton>
      <BaseButton variant="primary" type="submit" form="ask-token" :disabled="ask.isPending.value">
        {{ ask.isPending.value ? "Sending…" : "Send request" }}
      </BaseButton>
    </template>
  </SlideOver>
</template>
