<script setup lang="ts">
import { computed } from "vue";
import type { RollupUnitRow } from "@silvicom/shared";
import { DataTable, DataWorkspace, QueryState, StatCard, type DataTableColumn } from "@silvicom/ui";
import { useAnnualDueQuery, useFleetpalCleanupQuery, useOpenWorkOrdersQuery, useUnresolvedDefectsQuery } from "./useShopBacklog";
import { useUnitsAttentionQuery } from "./useUnitShop";
import { useRepairCostDefaultWindow, useRepairCostQuery, type RepairCostFilter } from "./useRepairCost";
import { boundLabel, KIND_WORD, monthLabel, money, perMileLabel, unitPath } from "./repairCostRows";
import { lastAndPrevious, lastTwoMonths, nextMonthAfter, plural, serviceDueCounts, spendDelta } from "./shopOverview";
import { useOpens } from "@/composables/useOpens";
import { fmtMoney } from "@/lib/chartTheme";

/**
 * The Shop page's Summary — the first thing the page shows (audit of 2026-11-28: six tables and no
 * answer to "how is the shop doing"). Three questions, each answered by a list one click away:
 *
 *   1. **What needs doing now** — counts of the other tabs' lists and the trucks' service reasons.
 *      Each card opens its list; a card whose list this reader cannot open is not drawn (SP5).
 *   2. **What repairs cost** — the newest two months McLeod has been swept for, never month-to-date,
 *      each with its "found in McLeod" share beside it (D-FP4; `shopOverview.ts` explains why).
 *   3. **Which trucks cost the most** — the ten costliest units over those months, with cost per mile
 *      for the trucks (the same figure their own page shows), linking to the Repair cost tab for all.
 *
 * Nothing here is computed that a list does not also show: every count is a list's length and every
 * dollar is the roll-up's, so the summary and the tab it opens cannot disagree.
 *
 * The roadside count arrives as a prop from the Shop page, which already reads it for its tab badge:
 * roadside is another feature, and its query is not this feature's to import (`lint:boundaries`).
 */

const props = defineProps<{
  /** Open roadside repairs, from the page's own read; `null` while loading or when the screen is closed. */
  roadsideDue: number | null;
  roadsideLoading: boolean;
  roadsideError: boolean;
}>();

const opens = useOpens();
const may = {
  roadside: computed(() => opens("/shop/roadside-repairs")),
  defects: opens("/shop/defects"),
  orders: opens("/shop/work-orders"),
  cost: opens("/shop/repair-cost"),
  units: opens("/shop/units"),
};

const defectsQ = useUnresolvedDefectsQuery();
const ordersQ = useOpenWorkOrdersQuery();
const annualQ = useAnnualDueQuery();
const cleanupQ = useFleetpalCleanupQuery();
const attentionQ = useUnitsAttentionQuery(may.units);

const len = (rows: unknown[] | undefined) => (rows ? rows.length : null);
const service = computed(() => (attentionQ.data.value ? serviceDueCounts(attentionQ.data.value) : null));

interface NowCard { key: string; label: string; value: string; sub: string; to: string; loading: boolean; error: string | null; muted: boolean }
const nowCards = computed<NowCard[]>(() => {
  // A failed read is said on its card, never shown as a dash that reads like "none".
  const card = (key: string, label: string, n: number | null, sub: string, to: string, loading: boolean, failed: boolean): NowCard => ({
    key, label, value: n === null ? "—" : n.toLocaleString(), sub, to, loading, error: failed ? "Could not load" : null, muted: n === 0,
  });
  const out: NowCard[] = [];
  if (may.roadside.value) out.push(card("roadside", "Roadside repairs to certify", props.roadsideDue, "15 days from the inspection", "/shop?tab=roadside", props.roadsideLoading, props.roadsideError));
  if (may.defects) out.push(card("defects", "Open defects", len(defectsQ.data.value), "reported by drivers, not yet fixed", "/shop?tab=defects", defectsQ.isLoading.value, defectsQ.isError.value));
  if (may.orders) out.push(card("orders", "Open work orders", len(ordersQ.data.value), "in the shop now", "/shop?tab=work-orders", ordersQ.isLoading.value, ordersQ.isError.value));
  out.push(card("annual", "Annual inspections due", len(annualQ.data.value), "in the next 30 days or overdue", "/shop?tab=annual", annualQ.isLoading.value, annualQ.isError.value));
  if (may.units) {
    const s = service.value;
    out.push(card("service", "Service due", s ? s.due + s.overdue : null, s ? `${plural(s.overdue, "truck or trailer", "trucks or trailers")} overdue` : "preventive maintenance", "/shop/units", attentionQ.isLoading.value, attentionQ.isError.value));
  }
  if (may.orders) out.push(card("cleanup", "FleetPal records to finish", len(cleanupQ.data.value), "closed late or missing a description", "/shop?tab=cleanup", cleanupQ.isLoading.value, cleanupQ.isError.value));
  return out;
});

// ── Spend: the newest two months the ledger has been swept for ─────────────────────────────────
const def = useRepairCostDefaultWindow();
const spendWindow = computed(() => (def.window.value ? lastTwoMonths(def.window.value) : null));
const filter = computed<RepairCostFilter | null>(() =>
  may.cost && spendWindow.value ? { ...spendWindow.value, bucket: "month", kind: "all", page: 1 } : null,
);
const costQ = useRepairCostQuery(filter);
const answer = computed(() => costQ.data.value?.answer ?? null);
const months = computed(() => lastAndPrevious(answer.value?.buckets ?? []));
const waitingMonth = computed(() => (def.window.value ? monthLabel(nextMonthAfter(def.window.value.to)) : null));

const spendCards = computed(() => {
  const { last, prev } = months.value;
  const a = answer.value;
  if (!a || !last) return [];
  const name = (key: string) => monthLabel(key).split(" ")[0]!;
  const sub = (b: NonNullable<typeof last>) => `${plural(b.fleet.repairs, "repair")} · ${boundLabel(b.months, a.coverage)} of the bills found in McLeod`;
  const cards = [{ key: last.key, label: `Repair cost, ${monthLabel(last.key)}`, value: money(last.fleet.operational), sub: sub(last), delta: prev ? spendDelta(last.fleet.operational, prev.fleet.operational, fmtMoney, name(prev.key)) : undefined }];
  if (prev) cards.push({ key: prev.key, label: `Repair cost, ${monthLabel(prev.key)}`, value: money(prev.fleet.operational), sub: sub(prev), delta: undefined });
  return cards;
});

// ── The ten costliest units over the same months ───────────────────────────────────────────────
const TOP = 10;
const topRows = computed(() =>
  (answer.value?.units ?? []).slice(0, TOP).map((u: RollupUnitRow) => ({
    id: u.vehicleId ?? u.trailerId ?? u.fleetpalUnitIds.join(","),
    label: u.label ?? "No number",
    kindWord: KIND_WORD[u.kind],
    cost: u.total.operational,
    perMile: u.costPerMile,
    repairs: u.total.repairs,
    to: unitPath(u),
  })),
);
const TOP_COLUMNS: DataTableColumn[] = [
  { key: "label", label: "Unit", card: "title", cellClass: "font-medium text-ink" },
  { key: "kindWord", label: "Type", card: "meta", cellClass: "text-ink-secondary" },
  { key: "cost", label: "Repair cost", card: "figure", numeric: true },
  { key: "perMile", label: "Per mile", card: "figure", numeric: true },
  { key: "repairs", label: "Repairs", card: "meta", numeric: true, cellClass: "text-ink-secondary" },
];
const allUnitsLink = computed(() =>
  spendWindow.value ? `/shop?tab=cost&view=units&from=${spendWindow.value.from}&to=${spendWindow.value.to}` : "/shop?tab=cost&view=units",
);
</script>

<template>
  <div class="space-y-8">
    <section aria-labelledby="shop-now" class="space-y-3">
      <h2 id="shop-now" class="text-lg font-semibold text-ink">What needs doing now</h2>
      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard v-for="c in nowCards" :key="c.key" :label="c.label" :value="c.value" :sub="c.sub" :to="c.to" :loading="c.loading" :error="c.error" :muted="c.muted" />
      </div>
    </section>

    <template v-if="may.cost">
      <section aria-labelledby="shop-spend" class="space-y-3">
        <h2 id="shop-spend" class="text-lg font-semibold text-ink">What repairs cost</h2>
        <QueryState
          :loading="def.query.isPending.value || (filter !== null && costQ.isPending.value)"
          :error="def.query.isError.value || costQ.isError.value"
          :retrying="def.query.isFetching.value || costQ.isFetching.value"
          loading-text="Adding up the repair cost…"
          error-text="Could not load the repair cost."
          @retry="def.query.isError.value ? def.query.refetch() : costQ.refetch()"
        >
          <p v-if="def.window.value === null" class="text-sm text-ink-secondary" data-test="summary-spend-none">
            No month can be shown yet. A month's repair cost appears once McLeod's books for that month are in.
          </p>
          <template v-else>
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <StatCard v-for="c in spendCards" :key="c.key" :label="c.label" :value="c.value" :sub="c.sub" :delta="c.delta" to="/shop?tab=cost" />
            </div>
            <p v-if="waitingMonth" class="mt-2 text-sm text-ink-tertiary" data-test="summary-spend-waiting">
              Includes the shop's own labour. {{ waitingMonth }} appears once McLeod's books for it are in.
            </p>
          </template>
        </QueryState>
      </section>

      <section v-if="topRows.length" aria-labelledby="shop-top" class="space-y-3">
        <div class="flex items-baseline justify-between gap-3">
          <h2 id="shop-top" class="text-lg font-semibold text-ink">Costliest trucks and trailers, last two months</h2>
          <RouterLink :to="allUnitsLink" class="text-sm text-link hover:text-link-hover">See every unit</RouterLink>
        </div>
        <DataWorkspace>
          <!-- ui-adoption: unpaged — the ten costliest units, a fixed TOP; every unit, paged, is the Repair cost tab's "By truck or trailer", linked above. -->
          <!-- ui-adoption: never-paged — the ten costliest units, a fixed TOP; the paged list of every unit is the Repair cost tab's "By truck or trailer", linked above. -->
          <DataTable embedded :columns="TOP_COLUMNS" :rows="topRows" row-key="id" aria-label="Costliest trucks and trailers">
            <template #cell-label="{ row, value }">
              <RouterLink v-if="row.to" :to="row.to" class="text-link hover:text-link-hover">{{ value }}</RouterLink>
              <span v-else>{{ value }}</span>
            </template>
            <template #cell-cost="{ value }"><span class="font-semibold">{{ money(value) }}</span></template>
            <template #cell-perMile="{ value }">{{ perMileLabel(value) }}</template>
            <template #empty><p>No FleetPal repairs in these months.</p></template>
          </DataTable>
        </DataWorkspace>
      </section>
    </template>
  </div>
</template>
