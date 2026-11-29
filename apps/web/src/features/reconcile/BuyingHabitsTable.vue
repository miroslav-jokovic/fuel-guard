<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { AppCard as BaseCard, DataTable, type DataTableColumn, TablePagination } from "@silvicom/ui";
import { FUEL_EXCEPTION_KIND_LABELS, formatDisplayMonth, type BuyingHabitsTable } from "@silvicom/shared";
import { usd2 } from "./format";

/**
 * Buying habits on Fuel Costs (F02-F04 chunk 9a, Q-F2 ruled 2026-10-06): what was paid above the fleet's
 * own price by fuelling in an avoided state, at an avoided brand or off the network, one row per truck per
 * month with the drivers who fuelled it.
 *
 * They were findings in the fuel queue, 143 of 157 open on 2026-10-08, and none could be disputed: there
 * is no vendor to claim a habit back from. Here they are a cost to manage with the drivers, not a task to
 * close. The premium is filed per truck (Q-FUI3), so a driver has no amount of their own and the table
 * names drivers beside the truck rather than splitting money between them.
 */
const props = defineProps<{
  table: BuyingHabitsTable | undefined;
  loading: boolean;
  error: boolean;
}>();
/**
 * A failed read is the table's own failure, drawn by `DataTable` with its Retry (D-US5). It used to be a
 * danger-tinted line that said "Reload to try again", which reset the rest of the page; the page owns
 * the query, so the Retry asks it to refetch.
 */
const emit = defineEmits<{ retry: [] }>();

const PAGE_SIZE = 20;
const page = ref(1);
watch(() => props.table, () => { page.value = 1; });

const columns: DataTableColumn[] = [
  { key: "month", label: "Month", width: "xs", cellClass: "text-ink-secondary", card: "meta" },
  { key: "unit", label: "Unit", width: "xs", card: "title" },
  { key: "drivers", label: "Drivers", width: "md", cellClass: "text-ink-secondary", card: "sentence" },
  // Four amounts and room for three figures (D-SM1): the total and the two premiums that carry most of it
  // on a phone, the brand premium one tap away in the details.
  { key: "state", label: FUEL_EXCEPTION_KIND_LABELS.avoided_state_premium, numeric: true, width: "sm", card: "figure" },
  { key: "network", label: FUEL_EXCEPTION_KIND_LABELS.off_network_premium, numeric: true, width: "sm", card: "figure" },
  { key: "brand", label: FUEL_EXCEPTION_KIND_LABELS.avoided_brand_premium, numeric: true, width: "sm", card: "detail" },
  { key: "total", label: "Total", numeric: true, width: "sm", card: "figure" },
];

// To the cent, like the stored amounts the accept is checked against. A zero is a dash: "nothing paid this way" reads at a glance, and a column of $0.00 hides the ones that matter.
const money = (n: number) => (n === 0 ? "—" : usd2(n));
const all = computed(() => props.table?.rows ?? []);
const shown = computed(() =>
  all.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE).map((r) => ({
    id: `${r.month}|${r.unit}`,
    month: formatDisplayMonth(r.month),
    unit: r.unit,
    drivers: r.drivers.length ? r.drivers.join(", ") : "Not on the fills",
    state: money(r.byKind.avoided_state_premium),
    network: money(r.byKind.off_network_premium),
    brand: money(r.byKind.avoided_brand_premium),
    total: usd2(r.total),
  })),
);
</script>

<template>
  <section class="space-y-2" aria-labelledby="buying-habits-heading">
    <div class="flex flex-wrap items-baseline justify-between gap-3">
      <h3 id="buying-habits-heading" class="text-sm font-semibold text-ink">Buying habits</h3>
      <p v-if="table && !error" class="text-sm text-ink-secondary">
        <span class="font-semibold tabular-nums text-ink" data-testid="buying-habits-total">{{ usd2(table.total) }}</span>
        paid above the fleet's price in these months
      </p>
    </div>
    <p class="text-xs text-ink-tertiary">
      Fuel bought in an avoided state, at an avoided brand or off the network, per truck and month. Whole months are
      shown. There is no vendor to claim these back from, so they are not in Fuel problems.
    </p>
    <BaseCard padding="none">
      <DataTable
        embedded
        :columns="columns"
        :rows="shown"
        row-key="id"
        :loading="loading"
        :error="error ? 'Could not load the buying habits.' : null"
        empty-text="No premiums paid in these months."
        @retry="emit('retry')"
      >
        <template #cell-total="{ row }">
          <span class="font-medium tabular-nums text-ink">{{ row.total }}</span>
        </template>
        <template #footer>
          <TablePagination :page="page" :page-size="PAGE_SIZE" :total="all.length" @update:page="page = $event" />
        </template>
      </DataTable>
    </BaseCard>
  </section>
</template>
