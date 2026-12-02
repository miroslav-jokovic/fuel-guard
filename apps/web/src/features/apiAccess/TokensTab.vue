<script setup lang="ts">
import { computed, ref } from "vue";
import { DataTable, DataWorkspace, type DataTableColumn } from "@silvicom/ui";
import type { ApiTokenView } from "@silvicom/shared";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { formatDateTime } from "@/lib/format";
import { apiTokenBadge } from "./badges";
import { accessSummary } from "./scopeGrid";
import TokenDetailDrawer from "./TokenDetailDrawer.vue";
import { useRoleReaches, useTokensQuery } from "./useApiAccess";

/**
 * Tokens (INTEGRATION-API-PLAN D-API20): every token of the org, newest first — who it is for, what it
 * reaches, where, when it was last used and from where, and when it expires. A row opens its drawer.
 */
const tokens = useTokensQuery(computed(() => true));
const rows = computed(() => tokens.data.value ?? []);
const roles = computed(() => [...new Set(rows.value.map((t) => t.actsAsRole))]);
const reaches = useRoleReaches(roles);
const open = ref<ApiTokenView | null>(null);
/** The drawer follows the list, so a write's refreshed row is what it shows. */
const current = computed(() => (open.value ? (rows.value.find((t) => t.id === open.value!.id) ?? open.value) : null));

const DAY = 86_400_000;
/** Amber within 30 days of expiry, red once expired (D-API20). */
function expiryTone(t: ApiTokenView): string {
  const left = Date.parse(t.expiresAt) - Date.now();
  if (left <= 0) return "text-danger-700";
  if (left <= 30 * DAY) return "text-warning-700";
  return "text-ink-secondary";
}

const columns: DataTableColumn[] = [
  { key: "name", label: "Token", width: "lg", card: "title" },
  { key: "for", label: "For", width: "lg", card: "sentence" },
  { key: "access", label: "Access", width: "lg", card: "detail" },
  { key: "environment", label: "Environment", width: "sm", card: "meta" },
  { key: "lastUsedAt", label: "Last used", width: "lg", card: "meta" },
  { key: "expiresAt", label: "Expires", width: "md", card: "meta" },
  { key: "status", label: "Status", width: "sm", card: "status" },
];
</script>

<template>
  <DataWorkspace>
    <!-- ui-adoption: unpaged — one token per integration the org approved, a handful. -->
    <DataTable
      embedded
      cards
      :columns="columns"
      :rows="rows"
      row-key="id"
      :loading="tokens.isLoading.value"
      :error="tokens.isError.value ? 'Could not load API tokens.' : null"
      :retrying="tokens.isFetching.value"
      empty-text="No tokens yet. Create one for each system or company you approve."
      @retry="tokens.refetch()"
      @row-click="open = $event as ApiTokenView"
    >
      <template #cell-name="{ row }">
        <span class="font-medium text-ink">{{ row.name }}</span>
        <span class="ml-2 font-mono text-xs text-ink-muted">{{ row.prefix }}…</span>
      </template>
      <template #cell-for="{ row }">
        {{ row.forName ?? "—" }}
        <span class="text-ink-muted">· {{ row.kind === "system" ? "company or system" : "person" }}</span>
      </template>
      <template #cell-access="{ row }">{{ accessSummary(row.actsAsRole, reaches.get(row.actsAsRole) ?? null, row.ceiling) }}</template>
      <template #cell-environment="{ row }">{{ row.environment === "live" ? "Production" : "Sandbox" }}</template>
      <template #cell-lastUsedAt="{ row }">
        <template v-if="row.lastUsedAt">
          {{ formatDateTime(row.lastUsedAt) }}
          <span v-if="row.lastUsedIp" class="text-ink-muted">· {{ row.lastUsedIp }}</span>
        </template>
        <span v-else class="text-ink-tertiary">Never</span>
      </template>
      <template #cell-expiresAt="{ row }">
        <span :class="expiryTone(row as ApiTokenView)">{{ formatDateTime(row.expiresAt) }}</span>
      </template>
      <template #cell-status="{ row }">
        <span :class="[BADGE_BASE, toneClass(apiTokenBadge(row.status).tone)]">{{ apiTokenBadge(row.status).label }}</span>
      </template>
    </DataTable>
  </DataWorkspace>

  <TokenDetailDrawer :token="current" @close="open = null" />
</template>
