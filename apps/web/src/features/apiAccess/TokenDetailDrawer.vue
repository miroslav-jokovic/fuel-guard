<script setup lang="ts">
import { computed, ref, watch } from "vue";
import {
  AppButton as BaseButton,
  AppCallout,
  AppCheckbox,
  AppFormField as FormField,
  AppInput as BaseInput,
  AppRadioGroup,
  AppTextarea,
  FactList,
  QueryState,
  type Fact,
} from "@silvicom/ui";
import { USER_ROLE_LABELS, type ApiTokenView, type IssuedToken, type UserRole } from "@silvicom/shared";
import SlideOver from "@/components/SlideOver.vue";
import StepUpPrompt from "@/components/StepUpPrompt.vue";
import { useStepUpRetry } from "@/composables/useStepUpRetry";
import { formatDateTime } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import ScopeGrid from "./ScopeGrid.vue";
import TokenReveal from "./TokenReveal.vue";
import { accessSummary, ceilingOf, levelsOf, type Levels } from "./scopeGrid";
import { useReplaceToken, useRevokeToken, useTokenAccessQuery, useUpdateToken } from "./useApiAccess";

/**
 * One token (INTEGRATION-API-PLAN D-API20): what it reaches, read-only; Edit (name, scopes, addresses,
 * limit, confirmed actions); Revoke with a reason; Replace with a grace period — Samsara's "make a new
 * one, move the integration, then delete the old one", in one act. Every write is under step-up.
 */
const props = defineProps<{ token: ApiTokenView | null }>();
const emit = defineEmits<{ close: [] }>();

type Mode = "view" | "edit" | "revoke" | "replace";
const mode = ref<Mode>("view");
const toast = useToastStore();
const update = useUpdateToken();
const revoke = useRevokeToken();
const replace = useReplaceToken();
const { stepUpFor, holdForStepUp, confirmed, cancel } = useStepUpRetry();

const role = computed(() => props.token?.actsAsRole ?? null);
const userId = computed(() => props.token?.forUserId ?? null);
const access = useTokenAccessQuery(role, userId);
const levels = computed<Levels | null>(() => (access.data.value && props.token ? levelsOf(access.data.value, props.token.ceiling) : null));

const working = computed(() => props.token?.status === "active" || props.token?.status === "ending");
const edit = ref({ name: "", levels: null as Levels | null, ipText: "", rate: 300, mayStepUp: false });
const reason = ref("");
const grace = ref<0 | 24 | 168>(24);
const issued = ref<IssuedToken | null>(null);
const reveal = ref<{ done: (stored: boolean) => void } | null>(null);

watch(
  () => props.token?.id,
  () => {
    mode.value = "view";
    issued.value = null;
    reason.value = "";
    cancel();
  },
);

function startEdit(): void {
  const t = props.token!;
  edit.value = { name: t.name, levels: levels.value, ipText: t.ipAllowlist.join("\n"), rate: t.rateLimitPerMinute, mayStepUp: t.mayStepUp };
  mode.value = "edit";
}

const facts = computed<Fact[]>(() => {
  const t = props.token;
  if (!t) return [];
  return [
    { label: "For", value: t.kind === "system" ? `${t.forName ?? t.name} (company or system)` : (t.forName ?? "A member") },
    { label: "Acts as", value: USER_ROLE_LABELS[t.actsAsRole as UserRole] ?? t.actsAsRole },
    { label: "Access", value: accessSummary(t.actsAsRole, access.data.value ?? null, t.ceiling) },
    { label: "Environment", value: t.environment === "live" ? "Production" : "Sandbox" },
    { label: "Starts with", value: t.prefix },
    { label: "Expires", value: formatDateTime(t.expiresAt) },
    { label: "Last used", value: t.lastUsedAt ? `${formatDateTime(t.lastUsedAt)}${t.lastUsedIp ? ` from ${t.lastUsedIp}` : ""}` : "Never" },
    { label: "Calls per minute", value: t.rateLimitPerMinute, numeric: true },
    { label: "Allowed addresses", value: t.ipAllowlist.length ? t.ipAllowlist.join(", ") : "Any" },
    { label: "Confirmed actions", value: t.mayStepUp ? "Allowed" : "Not allowed", tone: t.mayStepUp ? "text-danger-700" : undefined },
    { label: "Created", value: `${formatDateTime(t.createdAt)}${t.createdByName ? ` by ${t.createdByName}` : ""}` },
    ...(t.revokedAt ? [{ label: t.status === "ending" ? "Stops" : "Revoked", value: `${formatDateTime(t.revokedAt)}${t.revokedReason ? ` — ${t.revokedReason}` : ""}` }] : []),
  ];
});

const busy = computed(() => update.isPending.value || revoke.isPending.value || replace.isPending.value);

async function run(act: () => Promise<void>, failed: string): Promise<void> {
  try {
    await act();
  } catch (e) {
    if (holdForStepUp(e, () => run(act, failed))) return;
    toast.error(failed, e instanceof Error ? e.message : undefined);
  }
}

const saveEdit = () =>
  run(async () => {
    const t = props.token!;
    const e = edit.value;
    await update.mutateAsync({
      id: t.id,
      body: {
        name: e.name,
        ceiling: access.data.value && e.levels ? ceilingOf(access.data.value, e.levels) : undefined,
        ipAllowlist: e.ipText.split(/[\s,]+/).filter(Boolean),
        rateLimitPerMinute: e.rate,
        mayStepUp: e.mayStepUp,
      },
    });
    toast.success("Token changed", t.name);
    mode.value = "view";
  }, "Could not change the token");

const doRevoke = () =>
  run(async () => {
    await revoke.mutateAsync({ id: props.token!.id, reason: reason.value });
    toast.success("Token revoked", "It stops working within a few seconds.");
    mode.value = "view";
  }, "Could not revoke the token");

const doReplace = () =>
  run(async () => {
    issued.value = await replace.mutateAsync({ id: props.token!.id, graceHours: grace.value });
  }, "Could not replace the token");

const graceOptions = [
  { value: 0, label: "Stop the old token now" },
  { value: 24, label: "Keep the old token working for 24 hours" },
  { value: 168, label: "Keep the old token working for 7 days" },
];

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
  <SlideOver :open="token !== null" size="lg" :title="issued ? 'Your new token' : (token?.name ?? '')" @close="close">
    <TokenReveal v-if="issued" ref="reveal" :token="issued.token" :name="issued.key.name" @done="revealed" />
    <StepUpPrompt v-else-if="stepUpFor" :reason="stepUpFor" @confirmed="confirmed" @cancel="cancel" />
    <div v-else-if="token" class="space-y-5">
      <template v-if="mode === 'view'">
        <FactList :facts="facts" :columns="2" />
        <QueryState :loading="access.isLoading.value" :error="access.error.value" error-text="Could not read this role's access." compact @retry="access.refetch()">
          <ScopeGrid v-if="levels && access.data.value" :role="token.actsAsRole" :max="access.data.value" :model-value="levels" readonly />
        </QueryState>
      </template>

      <form v-else-if="mode === 'edit'" id="edit-token" class="space-y-4" @submit.prevent="saveEdit">
        <FormField v-slot="{ id }" label="Token name">
          <BaseInput :id="id" v-model="edit.name" type="text" maxlength="80" />
        </FormField>
        <ScopeGrid v-if="edit.levels && access.data.value" v-model="edit.levels" :role="token.actsAsRole" :max="access.data.value" />
        <FormField v-slot="{ id }" label="Allowed addresses" hint="One IP address or network per line. Empty allows any address.">
          <AppTextarea :id="id" v-model="edit.ipText" />
        </FormField>
        <FormField v-slot="{ id }" label="Calls per minute">
          <BaseInput :id="id" v-model.number="edit.rate" type="number" min="1" max="6000" />
        </FormField>
        <AppCallout :tone="edit.mayStepUp ? 'danger' : 'info'">
          <AppCheckbox v-model="edit.mayStepUp" label="May perform confirmed actions" />
        </AppCallout>
      </form>

      <form v-else-if="mode === 'revoke'" id="revoke-token" class="space-y-4" @submit.prevent="doRevoke">
        <AppCallout tone="danger">Every call with this token is refused within a few seconds. A revoked token cannot be turned back on.</AppCallout>
        <FormField v-slot="{ id }" label="Why" hint="Kept with the token's history.">
          <AppTextarea :id="id" v-model="reason" maxlength="300" />
        </FormField>
      </form>

      <form v-else id="replace-token" class="space-y-4" @submit.prevent="doReplace">
        <p class="text-sm text-ink-muted">
          A new token with the same access is shown once. Move the integration to it; the old one stops when the time you choose runs out.
        </p>
        <AppRadioGroup :model-value="grace" :options="graceOptions" legend="The old token" @update:model-value="grace = Number($event) as 0 | 24 | 168" />
      </form>
    </div>

    <template v-if="token && !issued && !stepUpFor" #footer>
      <template v-if="mode === 'view'">
        <BaseButton @click="close">Close</BaseButton>
        <template v-if="working">
          <BaseButton @click="startEdit">Edit</BaseButton>
          <BaseButton @click="mode = 'replace'">Replace</BaseButton>
          <BaseButton variant="danger" @click="mode = 'revoke'">Revoke</BaseButton>
        </template>
      </template>
      <template v-else>
        <BaseButton :disabled="busy" @click="mode = 'view'">Back</BaseButton>
        <BaseButton
          :variant="mode === 'revoke' ? 'danger' : 'primary'"
          type="submit"
          :form="`${mode}-token`"
          :disabled="busy || (mode === 'revoke' && reason.trim().length < 3)"
        >
          {{ busy ? "Working…" : mode === "edit" ? "Save" : mode === "revoke" ? "Revoke token" : "Replace token" }}
        </BaseButton>
      </template>
    </template>
  </SlideOver>
</template>
