<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AppButton as BaseButton } from "@silvicom/ui";
import type { IssuedToken, OrgMember, TokenRequestView } from "@silvicom/shared";
import SlideOver from "@/components/SlideOver.vue";
import StepUpPrompt from "@/components/StepUpPrompt.vue";
import { useStepUpRetry } from "@/composables/useStepUpRetry";
import { useToastStore } from "@/stores/toast";
import TokenForm from "./TokenForm.vue";
import TokenReveal from "./TokenReveal.vue";
import { newDraft, toCreateBody, type TokenDraft } from "./tokenDraft";
import { useApproveRequest, useCreateToken } from "./useApiAccess";
import type { Reach } from "./scopeGrid";

/**
 * Create a token, or approve a request into one (INTEGRATION-API-PLAN D-API19). Both are one act under
 * step-up — "Approve and create" — and both end on the one-time reveal, to the ADMIN, who hands the
 * token over; it never travels by email.
 *
 * Owns its password prompt (MemberRenameDrawer's pattern): the prompt replaces the form and the same
 * write re-runs once the password is given.
 */
const props = defineProps<{ open: boolean; members: readonly OrgMember[]; request?: TokenRequestView | null }>();
const emit = defineEmits<{ close: [] }>();

const toast = useToastStore();
const create = useCreateToken();
const approve = useApproveRequest();
const { stepUpFor, holdForStepUp, confirmed, cancel } = useStepUpRetry();

const draft = ref<TokenDraft>(newDraft());
const issued = ref<IssuedToken | null>(null);
const form = ref<{ max: Reach | null } | null>(null);
const reveal = ref<{ done: (stored: boolean) => void } | null>(null);
const error = ref<string | null>(null);

watch(
  () => [props.open, props.request] as const,
  ([open, req]) => {
    if (!open) return;
    issued.value = null;
    error.value = null;
    const d = newDraft();
    if (req) {
      d.name = req.integrationName;
      d.partnerName = req.forCompany ?? req.requestedByName ?? "";
      d.preset = req.role === "admin" ? "full" : req.role === "auditor" ? "readonly" : "custom";
      d.customRole = req.role;
    }
    draft.value = d;
  },
  { immediate: true },
);

const busy = computed(() => create.isPending.value || approve.isPending.value);

async function submit(): Promise<void> {
  const built = toCreateBody(draft.value, props.members, form.value?.max ?? null);
  if (!built.ok) {
    error.value = built.error;
    return;
  }
  error.value = null;
  try {
    issued.value = props.request
      ? await approve.mutateAsync({ id: props.request.id, body: built.body })
      : await create.mutateAsync(built.body);
  } catch (e) {
    if (holdForStepUp(e, submit)) return;
    toast.error(props.request ? "Could not approve" : "Could not create the token", e instanceof Error ? e.message : undefined);
  }
}

function close(): void {
  if (issued.value && reveal.value) {
    reveal.value.done(false);
    return;
  }
  cancel();
  emit("close");
}

function revealed(): void {
  issued.value = null;
  emit("close");
}
</script>

<template>
  <SlideOver
    :open="open"
    size="lg"
    :title="issued ? 'Your new token' : request ? 'Approve request' : 'Create token'"
    :description="request && !issued ? `Asked by ${request.requestedByName ?? 'a member'}: ${request.purpose}` : undefined"
    @close="close"
  >
    <TokenReveal v-if="issued" ref="reveal" :token="issued.token" :name="issued.key.name" @done="revealed" />
    <template v-else>
      <StepUpPrompt v-if="stepUpFor" :reason="stepUpFor" @confirmed="confirmed" @cancel="cancel" />
      <!-- Hidden, not unmounted, behind the prompt: the re-run reads this form, and a remount would reset the grid. -->
      <form v-show="!stepUpFor" id="create-token" @submit.prevent="submit">
        <TokenForm ref="form" v-model="draft" :mode="request ? 'approve' : 'create'" :members="members" :asked-ceiling="request?.ceiling ?? null" />
        <p v-if="error" class="mt-4 text-sm text-danger-700" role="alert">{{ error }}</p>
      </form>
    </template>
    <template v-if="!issued" #footer>
      <BaseButton :disabled="busy" @click="close">Cancel</BaseButton>
      <BaseButton variant="primary" type="submit" form="create-token" :disabled="busy || stepUpFor !== null">
        {{ busy ? "Working…" : "Approve and create" }}
      </BaseButton>
    </template>
  </SlideOver>
</template>
