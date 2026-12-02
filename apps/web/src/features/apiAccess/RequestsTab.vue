<script setup lang="ts">
import { computed, ref } from "vue";
import {
  AppButton as BaseButton,
  AppFormField as FormField,
  AppTextarea,
  DataTable,
  DataWorkspace,
  FactList,
  type DataTableColumn,
  type Fact,
} from "@silvicom/ui";
import { USER_ROLE_LABELS, type OrgMember, type TokenRequestView, type UserRole } from "@silvicom/shared";
import SlideOver from "@/components/SlideOver.vue";
import StepUpPrompt from "@/components/StepUpPrompt.vue";
import { useStepUpRetry } from "@/composables/useStepUpRetry";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { formatDateTime } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import { apiRequestBadge } from "./badges";
import CreateTokenDrawer from "./CreateTokenDrawer.vue";
import { useDeclineRequest, useTokenRequestsQuery, useWithdrawRequest } from "./useApiAccess";

/**
 * Requests (INTEGRATION-API-PLAN D-API19): an admin sees every ask and approves it — into the create
 * drawer, the grid starting at what was asked — or declines with a reason. Anyone else sees their own
 * asks and may withdraw one still waiting. A decision is final (AK002).
 */
const props = defineProps<{ admin: boolean; members: readonly OrgMember[] }>();

const toast = useToastStore();
const requests = useTokenRequestsQuery();
const rows = computed(() => requests.data.value ?? []);
const open = ref<TokenRequestView | null>(null);
const approving = ref<TokenRequestView | null>(null);
const declining = ref(false);
const reason = ref("");
const decline = useDeclineRequest();
const withdraw = useWithdrawRequest();
const { stepUpFor, holdForStepUp, confirmed, cancel } = useStepUpRetry();

const facts = computed<Fact[]>(() => {
  const r = open.value;
  if (!r) return [];
  return [
    { label: "Asked by", value: r.requestedByName ?? "—" },
    { label: "Company", value: r.forCompany ?? "Our own system" },
    { label: "Acts as", value: USER_ROLE_LABELS[r.role as UserRole] ?? r.role },
    { label: "Sections limited", value: Object.keys(r.ceiling).length || "None", numeric: true },
    { label: "Asked", value: formatDateTime(r.createdAt) },
    ...(r.decidedAt ? [{ label: "Decided", value: `${formatDateTime(r.decidedAt)}${r.decidedByName ? ` by ${r.decidedByName}` : ""}` }] : []),
    ...(r.decisionReason ? [{ label: "Reason", value: r.decisionReason }] : []),
  ];
});

function close(): void {
  open.value = null;
  declining.value = false;
  reason.value = "";
  cancel();
}

async function doDecline(): Promise<void> {
  try {
    await decline.mutateAsync({ id: open.value!.id, reason: reason.value });
    toast.success("Request declined", open.value!.integrationName);
    close();
  } catch (e) {
    if (holdForStepUp(e, doDecline)) return;
    toast.error("Could not decline", e instanceof Error ? e.message : undefined);
  }
}

async function doWithdraw(): Promise<void> {
  try {
    await withdraw.mutateAsync(open.value!.id);
    toast.success("Request withdrawn", open.value!.integrationName);
    close();
  } catch (e) {
    toast.error("Could not withdraw", e instanceof Error ? e.message : undefined);
  }
}

function startApprove(): void {
  approving.value = open.value;
  open.value = null;
}

const columns: DataTableColumn[] = [
  { key: "integrationName", label: "Integration", width: "lg", card: "title" },
  { key: "forCompany", label: "Company", width: "lg", card: "sentence" },
  { key: "requestedByName", label: "Asked by", width: "lg", card: "meta" },
  { key: "role", label: "Acts as", width: "md", card: "detail" },
  { key: "createdAt", label: "Asked", width: "lg", card: "meta" },
  { key: "status", label: "Status", width: "md", card: "status" },
];
</script>

<template>
  <DataWorkspace>
    <!-- ui-adoption: unpaged — asks for API access, a handful a year; decided ones stay as the record. -->
    <DataTable
      embedded
      cards
      :columns="columns"
      :rows="rows"
      row-key="id"
      :loading="requests.isLoading.value"
      :error="requests.isError.value ? 'Could not load requests.' : null"
      :retrying="requests.isFetching.value"
      :empty-text="props.admin ? 'No requests. A member asks for access from this page.' : 'You have not asked for API access.'"
      @retry="requests.refetch()"
      @row-click="open = $event as TokenRequestView"
    >
      <template #cell-forCompany="{ row }">{{ row.forCompany ?? "Our own system" }}</template>
      <template #cell-role="{ row }">{{ USER_ROLE_LABELS[row.role as UserRole] ?? row.role }}</template>
      <template #cell-createdAt="{ row }">{{ formatDateTime(row.createdAt) }}</template>
      <template #cell-status="{ row }">
        <span :class="[BADGE_BASE, toneClass(apiRequestBadge(row.status).tone)]">{{ apiRequestBadge(row.status).label }}</span>
      </template>
    </DataTable>
  </DataWorkspace>

  <SlideOver :open="open !== null" :title="open?.integrationName ?? ''" @close="close">
    <StepUpPrompt v-if="stepUpFor" :reason="stepUpFor" @confirmed="confirmed" @cancel="cancel" />
    <div v-else-if="open" class="space-y-4">
      <p class="whitespace-pre-line text-sm text-ink">{{ open.purpose }}</p>
      <FactList :facts="facts" :columns="2" />
      <form v-if="declining" id="decline-request" @submit.prevent="doDecline">
        <FormField v-slot="{ id }" label="Why" hint="The member who asked sees this.">
          <AppTextarea :id="id" v-model="reason" maxlength="1000" />
        </FormField>
      </form>
    </div>
    <template v-if="open && open.status === 'pending' && !stepUpFor" #footer>
      <template v-if="admin && declining">
        <BaseButton @click="declining = false">Back</BaseButton>
        <BaseButton variant="danger" type="submit" form="decline-request" :disabled="decline.isPending.value || reason.trim().length < 3">
          Decline request
        </BaseButton>
      </template>
      <template v-else-if="admin">
        <BaseButton variant="danger" @click="declining = true">Decline…</BaseButton>
        <BaseButton variant="primary" @click="startApprove">Review and approve…</BaseButton>
      </template>
      <BaseButton v-else :disabled="withdraw.isPending.value" @click="doWithdraw">Withdraw request</BaseButton>
    </template>
  </SlideOver>

  <CreateTokenDrawer v-if="admin" :open="approving !== null" :members="members" :request="approving" @close="approving = null" />
</template>
