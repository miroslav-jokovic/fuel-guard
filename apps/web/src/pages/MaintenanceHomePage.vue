<script setup lang="ts">
import { computed } from "vue";
import { useRouter } from "vue-router";
import { AppTabs, useQueryState } from "@silvicom/ui";
import { repairOpen, SHOP_ANNUAL_DUE_TAB, SHOP_QUERY_KEYS } from "@silvicom/shared";
import PageHeader from "@/components/ui/PageHeader.vue";
import WalkActions, { type WalkAction } from "@/components/WalkActions.vue";
import { useAnnualDueQuery, useFleetpalCleanupQuery, useOpenWorkOrdersQuery, useUnresolvedDefectsQuery } from "@/features/maintenance/useShopBacklog";
import ShopDefectsPanel from "@/features/maintenance/ShopDefectsPanel.vue";
import ShopWorkOrdersPanel from "@/features/maintenance/ShopWorkOrdersPanel.vue";
import ShopAnnualDuePanel from "@/features/maintenance/ShopAnnualDuePanel.vue";
import ShopRepairBillsPanel from "@/features/maintenance/ShopRepairBillsPanel.vue";
import ShopRepairCostPanel from "@/features/maintenance/ShopRepairCostPanel.vue";
import ShopSummaryPanel from "@/features/maintenance/ShopSummaryPanel.vue";
import ShopCleanupPanel from "@/features/maintenance/ShopCleanupPanel.vue";
import RoadsideRepairsPanel from "@/features/roadside/RoadsideRepairsPanel.vue";
import { useRoadsideRepairsDueQuery } from "@/features/roadside/useRoadsideInspections";
import { useOpens } from "@/composables/useOpens";
import { useSessionStore } from "@/stores/session";

/**
 * The Shop page: one tab per list (MAINTENANCE-SECTION-REDESIGN-PROPOSAL §7a.3, M6; contract §9 rule 9).
 *
 * ── WHY TABS, AFTER M2 BUILT A STACKED WORKLIST ───────────────────────────────────────────────
 * M2 made this page seven stacked groups of five rows each, every one with an "All N" link to a page of
 * its own (D-MX2). The owner's review of 2026-10-28 named what that cost: the shop was the one section
 * that did not work like the rest of the product — every other list is tabs over one standard table —
 * and its tables had no pager, so "all" lived somewhere else. So the lists the worklist previewed ARE
 * the page now, each a whole, searchable, paged list, and the four pages that held them are its tabs:
 *
 *   Summary · Roadside repairs · Defects · Work orders · Annual due · Repair bills · Repair cost · FleetPal cleanup
 *
 * Their old addresses redirect here with the tab set (`routes/maintenance.ts`), so an alert or a
 * bookmark lands on the same list. Each tab still answers to its own screen's grant — a tab whose
 * screen the guard would refuse this reader is not drawn — so a per-person denial means what it did.
 *
 * ── WHICH TAB IT OPENS ON ─────────────────────────────────────────────────────────────────────
 * The URL's `?tab=` when there is one; otherwise **Summary** (audit of 2026-11-28). Until then the page
 * opened on the first list with rows, in deadline order — which answered "what is first in line" and
 * never "how is the shop doing", so a reader new to the page met a table of FleetPal codes and nothing
 * saying what it added up to. Summary's cards are the other tabs' counts, each opening its list, so
 * the deadline order still reads top to bottom on it. Missing equipment and Running low left this page
 * for the pages that own them (Equipment, M7; Shop parts, M8).
 *
 * ── FLEETPAL CLEANUP ──────────────────────────────────────────────────────────────────────────
 * The last tab: work orders whose FleetPal record is unfinished. It answers to the Work orders grant,
 * because it is a view of the same FleetPal work orders.
 */

const router = useRouter();
const session = useSessionStore();
const opens = useOpens();

// The counts on the tabs. Each panel reads the same query key, so vue-query asks once.
const defectsQ = useUnresolvedDefectsQuery();
const ordersQ = useOpenWorkOrdersQuery();
const annualQ = useAnnualDueQuery();
const cleanupQ = useFleetpalCleanupQuery();
const roadsideOpen = computed(() => opens("/shop/roadside-repairs"));
const roadsideQ = useRoadsideRepairsDueQuery(roadsideOpen);

const count = (rows: unknown[] | undefined) => (rows ? rows.length || undefined : undefined);
const roadsideDue = computed(() => (roadsideQ.data.value ? roadsideQ.data.value.filter(repairOpen) : undefined));

/** Deadline order, which is also the order a quiet-day fallback walks. */
const ALL_TABS = [
  { value: "summary", label: "Summary", screen: "/shop", rows: () => undefined },
  { value: "roadside", label: "Roadside repairs", screen: "/shop/roadside-repairs", rows: () => roadsideDue.value },
  { value: "defects", label: "Defects", screen: "/shop/defects", rows: () => defectsQ.data.value },
  { value: "work-orders", label: "Work orders", screen: "/shop/work-orders", rows: () => ordersQ.data.value },
  { value: SHOP_ANNUAL_DUE_TAB, label: "Annual due", screen: "/shop", rows: () => annualQ.data.value },
  { value: "bills", label: "Repair bills", screen: "/shop/repair-spend", rows: () => undefined },
  // FleetPal's side of the same money, per period and unit (F9d); Maintenance, never Finance (D-FP3).
  { value: "cost", label: "Repair cost", screen: "/shop/repair-cost", rows: () => undefined },
  { value: "cleanup", label: "FleetPal cleanup", screen: "/shop/work-orders", rows: () => cleanupQ.data.value },
] as const;
type TabKey = (typeof ALL_TABS)[number]["value"];

const shown = computed(() => ALL_TABS.filter((t) => opens(t.screen)));
const tabs = computed(() => shown.value.map((t) => ({ value: t.value, label: t.label, badge: count(t.rows()) })));

const qs = useQueryState();
// The tab key and the Annual due tab's name are the link contract's (F21 R4b): Ask AI links here.
const asked = qs.param(SHOP_QUERY_KEYS.tab, ALL_TABS.map((t) => t.value));
const tab = computed<TabKey>({
  get: () => {
    const keys = shown.value.map((t) => t.value) as TabKey[];
    if (keys.includes(asked.value as TabKey)) return asked.value as TabKey;
    return (keys.includes("summary") ? "summary" : keys[0] ?? "summary") as TabKey;
  },
  // A tab is a different list, so its search, filters, sort and page do not follow it across.
  set: (v) => void router.replace({ query: { [SHOP_QUERY_KEYS.tab]: v } }),
});

const actions = computed<WalkAction[]>(() =>
  session.can("maintenance") && opens("/shop/scan") ? [{ label: "Scan", primary: true, onClick: () => router.push("/shop/scan") }] : [],
);
</script>

<template>
  <div class="space-y-6">
    <PageHeader description="How the shop is doing, and what needs doing next.">
      <template v-if="actions.length" #actions>
        <WalkActions :actions="actions" />
      </template>
    </PageHeader>

    <AppTabs v-model="tab" :tabs="tabs" label="Shop lists" id-prefix="shop" />

    <div :id="`shop-panel-${tab}`" role="tabpanel" :aria-labelledby="`shop-tab-${tab}`">
      <ShopSummaryPanel
        v-if="tab === 'summary'"
        :roadside-due="roadsideOpen ? (roadsideDue?.length ?? null) : null"
        :roadside-loading="roadsideOpen && roadsideQ.isLoading.value"
        :roadside-error="roadsideOpen && roadsideQ.isError.value"
      />
      <RoadsideRepairsPanel v-else-if="tab === 'roadside'" />
      <ShopDefectsPanel v-else-if="tab === 'defects'" />
      <ShopWorkOrdersPanel v-else-if="tab === 'work-orders'" />
      <ShopAnnualDuePanel v-else-if="tab === 'annual'" />
      <ShopRepairBillsPanel v-else-if="tab === 'bills'" />
      <ShopRepairCostPanel v-else-if="tab === 'cost'" />
      <ShopCleanupPanel v-else-if="tab === 'cleanup'" />
    </div>

    <WalkActions v-if="actions.length" :actions="actions" bar />
  </div>
</template>
