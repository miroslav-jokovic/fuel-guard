<script setup lang="ts">
import { computed } from "vue";
import { DataTable, DataWorkspace, FilterBar, useQueryState, type DataTableColumn } from "@silvicom/ui";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import { formatDateTime } from "@/lib/format";
import { useTokensQuery, useTokenUsageQuery } from "./useApiAccess";

/**
 * Activity (INTEGRATION-API-PLAN D-API20): per token, calls today and over the period, and the calls
 * refused — 401 (bad or stopped token), 403 (outside its scope), 429 (over its limit) — summed from
 * `api_key_usage_daily`. "Today" is the API's UTC day, the day the counter writes.
 *
 * The plan's "last 50 requests" is NOT here: API-2a counts calls per day and keeps no per-request log
 * for a token (plan §8, API-2a). It is recorded in the plan as an open item, not drawn from a source
 * that does not exist.
 */
const PERIODS = ["7", "30", "90"];
const qs = useQueryState();
const days = qs.param("days", PERIODS, "30");
const usage = useTokenUsageQuery(computed(() => Number(days.value)), computed(() => true));
const tokens = useTokensQuery(computed(() => true));

const today = () => new Date().toISOString().slice(0, 10);

const rows = computed(() => {
  const byKey = new Map<string, { calls: number; today: number; ok: number; unauthorized: number; forbidden: number; rateLimited: number }>();
  const day = today();
  for (const u of usage.data.value ?? []) {
    const a = byKey.get(u.apiKeyId) ?? { calls: 0, today: 0, ok: 0, unauthorized: 0, forbidden: 0, rateLimited: 0 };
    a.calls += u.calls;
    if (u.day === day) a.today += u.calls;
    a.ok += u.ok;
    a.unauthorized += u.unauthorized;
    a.forbidden += u.forbidden;
    a.rateLimited += u.rateLimited;
    byKey.set(u.apiKeyId, a);
  }
  return (tokens.data.value ?? [])
    .filter((t) => byKey.has(t.id) || t.status === "active" || t.status === "ending")
    .map((t) => ({ id: t.id, name: t.name, lastUsedAt: t.lastUsedAt, ...(byKey.get(t.id) ?? { calls: 0, today: 0, ok: 0, unauthorized: 0, forbidden: 0, rateLimited: 0 }) }));
});

const dayOptions = [
  { value: "7", label: "Last 7 days" },
  { value: "30", label: "Last 30 days" },
  { value: "90", label: "Last 90 days" },
];

const columns: DataTableColumn[] = [
  { key: "name", label: "Token", width: "lg", card: "title" },
  { key: "today", label: "Calls today", numeric: true, width: "sm", card: "figure" },
  { key: "calls", label: "Calls in period", numeric: true, width: "sm", card: "detail" },
  { key: "unauthorized", label: "Refused 401", numeric: true, width: "sm", card: "detail" },
  { key: "forbidden", label: "Refused 403", numeric: true, width: "sm", card: "detail" },
  { key: "rateLimited", label: "Over limit 429", numeric: true, width: "sm", card: "detail" },
  { key: "lastUsedAt", label: "Last used", width: "lg", card: "meta" },
];
</script>

<template>
  <DataWorkspace>
    <FilterBar embedded :active-count="days === '30' ? 0 : 1" @clear-all="days = '30'">
      <template #filters>
        <FilterSelect v-model="days" :options="dayOptions" label="Period" />
      </template>
    </FilterBar>
    <!-- ui-adoption: unpaged — one row per token the org holds, a handful; tokens are issued one per integration. -->
    <DataTable
      embedded
      cards
      :columns="columns"
      :rows="rows"
      row-key="id"
      :loading="usage.isLoading.value || tokens.isLoading.value"
      :error="usage.isError.value || tokens.isError.value ? 'Could not load API activity.' : null"
      :retrying="usage.isFetching.value"
      empty-text="No working tokens and no calls in this period."
      @retry="usage.refetch()"
    >
      <template #cell-lastUsedAt="{ row }">
        <template v-if="row.lastUsedAt">{{ formatDateTime(row.lastUsedAt) }}</template>
        <span v-else class="text-ink-tertiary">Never</span>
      </template>
    </DataTable>
  </DataWorkspace>
</template>
