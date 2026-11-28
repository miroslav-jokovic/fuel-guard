<script setup lang="ts">
import { computed, ref } from "vue";
import { useRoute, useRouter, RouterLink } from "vue-router";
import {
  AppButton as BaseButton,
  AppCallout,
  QueryState,
  DataTable,
  type DataTableColumn,
  StatCard,
} from "@silvicom/ui";
import { IFTA_QUERY_KEYS, iftaToQuery, STATE_NAMES } from "@silvicom/shared";
import PageHeader from "@/components/ui/PageHeader.vue";
import SamsaraFeedLine from "@/components/SamsaraFeedLine.vue";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import ReportScopeBar from "@/components/ui/ReportScopeBar.vue";
import {
  parseQuarterKey, quarterKey, quarterLabel, selectableQuarters, useIftaPeriodQuery,
  type IftaQuarter,
} from "@/features/ifta/useIftaPeriod";
import { usd, usd3, gal, pct1 } from "@/features/reconcile/format";
import DriverFuelUploadDialog from "@/features/ifta/DriverFuelUploadDialog.vue";
import ExportButton, { type ExportItem } from "@/components/ExportButton.vue";
import { useSessionStore } from "@/stores/session";

/**
 * The IFTA jurisdiction ledger — what the carrier owes each jurisdiction against what it has paid.
 *
 * ── WHY THIS IS A PAGE AND NOT A NINTH TAB ON FUEL SPEND ────────────────────────────────────────
 * Fuel Spend answers "what did fuel cost and why", for a fleet manager, weekly. This answers "what do
 * we owe whom", for a controller, quarterly. They share a tax table and nothing else, and a quarterly
 * tax filing behind a tab called Fuel Spend is a filing nobody finds.
 *
 * ── THE HEALTH LINE IS ABOVE THE MONEY, NOT BELOW IT ────────────────────────────────────────────
 * Liability scales linearly with fleet MPG, so a period whose MPG is impossible produces a table of
 * confident, wrong dollar figures that look exactly like right ones. On 2026 Q2 that MPG was 10.5 and
 * the cause was a 31-day hole in the fuel feed worth about $1.03M. So the tie-out and the MPG verdict
 * render ABOVE the jurisdiction table and the table is dimmed behind them — the same argument F1 made
 * for putting a coverage figure beside a headline rather than in a caution strip below the fold.
 */
const route = useRoute();
const router = useRouter();

/**
 * The quarter lives in the URL, because a filing is something one person prepares and another checks.
 * A page whose period dies on refresh cannot be sent to anybody.
 */
const NOW = new Date();
const quarters = selectableQuarters(NOW);
// The quarter's URL key is the IFTA link contract's (F21 R4b), so Ask AI's "Open in IFTA" lands on it.
const quarter = computed<IftaQuarter>(() => parseQuarterKey(route.query[IFTA_QUERY_KEYS.quarter] as string) ?? quarters[0]!);
const quarterOptions = quarters.map((q) => ({ value: quarterKey(q), label: quarterLabel(q) }));
const selectedKey = computed<string>({
  get: () => quarterKey(quarter.value),
  set: (v) => void router.replace({ query: { ...route.query, [IFTA_QUERY_KEYS.quarter]: v } }),
});

const { data, isLoading, isError, error, isFetching, refetch } = useIftaPeriodQuery(quarter);
const position = computed(() => data.value?.position ?? null);
const tieOut = computed(() => data.value?.tieOut ?? null);
const summary = computed(() => data.value?.summary ?? null);

/**
 * What "gallons bought" owes to receipts — the fuel no card feed sees: driver-paid fills the office
 * uploaded (IP8) and receipts keyed in McLeod (IP6). Said every time, including when there are none:
 * a quarter's receipts arrive in the week after it closes, so "card fills only" is a fact about the
 * quarter, not silence.
 */
const SOURCE_WORDS = { fuel_app: "uploaded from the fuel app", mcleod_export: "uploaded from McLeod", mcleod: "keyed in McLeod" } as const;
const receiptLine = computed(() => {
  const r = data.value?.receipts;
  const p = position.value;
  if (!r || !p) return null;
  const count = r.jurisdictions.reduce((n, j) => n + j.receipts, 0);
  const parts: string[] = [];
  const bySource = (r.sources ?? []).map((s) => `${s.receipts.toLocaleString("en-US")} ${SOURCE_WORDS[s.source]}`);
  parts.push(
    count > 0
      ? `Gallons bought include ${gal(p.receiptGallons)} gal from ${count.toLocaleString("en-US")} driver-paid receipt${count === 1 ? "" : "s"}${bySource.length ? ` (${bySource.join(", ")})` : ""}`
      : "No driver-paid receipts for this quarter yet, so gallons bought are card fills only. Upload the fuel app's report or McLeod's fuel ticket listing once the quarter closes",
  );
  if (r.duplicatesDropped > 0) {
    parts.push(
      `${r.duplicatesDropped} more matched a card fill or a better-documented copy of the same receipt (same truck, state, day and gallons) and ${r.duplicatesDropped === 1 ? "is" : "are"} counted once`,
    );
  }
  if (r.unmatched > 0) {
    parts.push(
      `${r.unmatched} came from McLeod unit${r.unmatchedUnits.length === 1 ? "" : "s"} ${r.unmatchedUnits.join(", ")}, matched to no truck here, and ${r.unmatched === 1 ? "is" : "are"} counted in ${r.unmatched === 1 ? "its" : "their"} state`,
    );
  }
  return `${parts.join(" · ")}.`;
});

/** Driver-paid fuel uploads (IP8): anyone who can see the page sees the uploads; fuel managers upload. */
const session = useSessionStore();
const canManageFuel = computed(() => session.can("fuel"));
const uploadOpen = ref(false);

/**
 * The return as a file (IP9): Excel carries the truck × state grids and every fill, the PDF the return
 * and one block per truck. Same quarter as the page, same gate as the page (fuel view).
 */
const exportQuery = computed(() => `year=${quarter.value.year}&quarter=${quarter.value.quarter}`);
const exportName = computed(() => `ifta-return-${quarter.value.year}-Q${quarter.value.quarter}`);
const exportItems = computed<readonly ExportItem[]>(() => [
  {
    key: "xlsx",
    label: "Excel workbook",
    description: "Truck-by-state grids and every fill",
    href: `/api/ifta/return.xlsx?${exportQuery.value}`,
    filename: `${exportName.value}.xlsx`,
  },
  {
    key: "pdf",
    label: "PDF return",
    description: "Return summary with one section per truck",
    href: `/api/ifta/return.pdf?${exportQuery.value}`,
    filename: `${exportName.value}.pdf`,
  },
]);

/**
 * One line saying whether the numbers below can be trusted, in the order a reader needs them.
 *
 * The MPG verdict comes first because every liability derives from it. The tie-out's concern comes
 * second and only when it adds something the MPG line did not already say — two paragraphs restating
 * one problem is how a warning stops being read.
 */
const health = computed(() => {
  const p = position.value;
  const t = tieOut.value;
  if (!p || !t) return null;
  if (data.value?.neverFetched) {
    return {
      tone: "caution" as const,
      lead: "No jurisdiction miles have been pulled for this quarter yet, so nothing here can be filed on.",
      detail: "The IFTA sync runs daily and reaches back three months; a quarter older than that needs a backfill.",
    };
  }
  if (p.mpg.verdict !== "plausible") {
    return { tone: "danger" as const, lead: p.mpg.concern ?? "", detail: t.verdict === "fuel_missing" ? t.concern : null };
  }
  if (t.verdict !== "agree" && t.verdict !== "odometer_short") {
    return { tone: "caution" as const, lead: t.concern ?? "", detail: null };
  }
  return null;
});

/** Samsara's own account of why ITS figures are short, in words rather than four integers. */
const samsaraNotes = computed(() => {
  const t = summary.value?.troubleshooting;
  if (!t) return [];
  const out: string[] = [];
  const n = (k: string) => Number(t[k] ?? 0);
  if (t.noPurchasesFound === true) out.push("Samsara found no fuel purchases of its own for this quarter.");
  if (n("unassignedFuelTypeVehicles") > 0) {
    out.push(
      `${n("unassignedFuelTypeVehicles")} vehicles have no fuel type set in Samsara, so it cannot attribute ` +
        "purchases to them — which is why its own fuel figure is not used here. The credit side below is ours.",
    );
  }
  if (n("unassignedVehiclePurchases") > 0) out.push(`${n("unassignedVehiclePurchases")} of Samsara's purchases are not attached to a vehicle.`);
  if (n("unassignedFuelTypePurchases") > 0) out.push(`${n("unassignedFuelTypePurchases")} of Samsara's purchases have no fuel type.`);
  return out;
});

const rows = computed(() =>
  (position.value?.jurisdictions ?? []).map((j) => ({
    id: j.jurisdiction,
    jurisdiction: STATE_NAMES[j.jurisdiction] ?? j.jurisdiction,
    taxableMiles: j.taxableMiles.toLocaleString("en-US"),
    consumed: j.gallonsConsumed == null ? "—" : gal(j.gallonsConsumed),
    rate: j.ratePerGal == null ? "—" : usd3(j.ratePerGal),
    liability: j.liability == null ? "—" : usd(j.liability),
    purchased: gal(j.gallonsPurchased),
    fromReceipts: j.gallonsFromReceipts > 0 ? gal(j.gallonsFromReceipts) : null,
    credit: j.credit == null ? "—" : usd(j.credit),
    net: j.net == null ? "not priced" : usd(j.net),
    surcharge: j.surcharge == null || j.surcharge === 0 ? "—" : usd(j.surcharge),
  })),
);
// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const cols: DataTableColumn[] = [
  { key: "jurisdiction", label: "Jurisdiction", width: "lg", cellClass: "text-ink-secondary", card: "title" },
  { key: "taxableMiles", label: "Taxable miles", numeric: true, width: "sm", card: "figure" },
  { key: "consumed", label: "Gallons burned", numeric: true, width: "sm", card: "detail" },
  { key: "rate", label: "Rate / gal", numeric: true, width: "sm", card: "detail" },
  { key: "liability", label: "Owed", numeric: true, width: "sm", card: "figure" },
  { key: "purchased", label: "Gallons bought", numeric: true, width: "sm", card: "detail" },
  { key: "credit", label: "Paid at the pump", numeric: true, width: "sm", card: "figure" },
  { key: "net", label: "Net", numeric: true, width: "sm", card: "meta" },
  { key: "surcharge", label: "Surcharge", numeric: true, width: "sm", card: "detail" },
];
const barCount = computed(() => position.value?.jurisdictions.length ?? 0);
/**
 * A row opens the trucks behind it, for the same quarter. The click is the mouse's path; the link in
 * the jurisdiction cell is the keyboard's and the screen reader's (contract §5.7 — a row that only
 * opens on click has nothing focusable in it).
 */
const jurisdictionLink = (code: string) => ({ path: `/ifta/${code}`, query: iftaToQuery(quarter.value) });
const openJurisdiction = (row: Record<string, unknown>) => void router.push(jurisdictionLink(String(row.id)));
</script>

<template>
  <div class="space-y-6">
    <PageHeader description="What each jurisdiction is owed for the miles driven there, against the fuel tax already paid at its pumps.">
      <template #actions>
        <ExportButton
          data-testid="export-ifta"
          :items="exportItems"
          :scope="quarterLabel(quarter)"
        />
        <BaseButton data-testid="open-driver-fuel" @click="uploadOpen = true">Driver-paid fuel</BaseButton>
      </template>
    </PageHeader>
    <!-- Mounted on open, so its upload list and truck list load when somebody asks for them. -->
    <DriverFuelUploadDialog v-if="uploadOpen" :open="uploadOpen" :can-manage="canManageFuel" @close="uploadOpen = false" />

    <!-- SAM-S5: how current the telematics behind this page is, before its numbers are believed.
         The jurisdiction miles the ledger owes tax on come from one tier and nothing else. -->
    <SamsaraFeedLine :feeds="['ifta']" />

    <ReportScopeBar
      title="Reporting quarter"
      description="All return figures and exports use this filing period."
      :count="barCount"
      count-label="jurisdictions"
    >
      <template #control>
        <FilterSelect v-model="selectedKey" :options="quarterOptions" label="Quarter" />
      </template>
    </ReportScopeBar>

    <QueryState
      :loading="isLoading"
      :error="isError ? error : null"
      :retrying="isFetching"
      loading-text="Loading the quarter…"
      error-text="Could not load this quarter."
      @retry="refetch()"
    >
      <template v-if="position && summary">
        <!-- Above the money, deliberately. Every figure in the table derives from the fleet MPG, so a
             period whose MPG is impossible produces confident wrong dollars that look exactly like
             right ones — which is precisely what 2026 Q2 did at 10.5 mpg. -->
        <AppCallout v-if="health" :tone="health.tone">
          <span class="block font-semibold">{{ health.lead }}</span>
          <span v-if="health.detail" class="mt-1 block font-normal">{{ health.detail }}</span>
        </AppCallout>

        <div class="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatCard label="Owed" :value="usd(position.liability)" sub="for the miles driven" />
          <StatCard label="Paid at the pump" :value="usd(position.credit)" sub="on fuel bought" />
          <StatCard
            label="Net"
            :value="usd(position.net)"
            :sub="position.net >= 0 ? 'still owed across all jurisdictions' : 'refundable across all jurisdictions'"
            :sub-tone="position.net > 0 ? 'text-danger-700' : undefined"
          />
          <StatCard
            label="Fleet MPG used"
            :value="position.mpg.fleetMpg == null ? '—' : position.mpg.fleetMpg.toFixed(2)"
            :sub="`${gal(position.mpg.totalGallons)} gal over ${position.mpg.totalMiles.toLocaleString('en-US')} mi`"
            :sub-tone="position.mpg.verdict === 'plausible' ? undefined : 'text-danger-700'"
          />
        </div>

        <!-- Every figure above is measured over something narrower than "this quarter", and each one
             says what. A dollar figure whose denominator is not on screen beside it is a defect. -->
        <p class="text-xs text-ink-tertiary">
          {{ summary.vehicles }} trucks ·
          <template v-if="position.pricedMileShare != null">
            {{ pct1(position.pricedMileShare) }} of miles in jurisdictions this product can price<template v-if="position.unpriced.length">
              ({{ position.unpriced.join(", ") }} cannot be)</template> ·
          </template>
          {{ summary.monthsFetched }} of 3 months pulled from Samsara<template v-if="summary.anyProvisional">, at least one still provisional</template>
          <template v-if="summary.maxUnmapped > 0"> · {{ summary.maxUnmapped }} vehicle(s) Samsara reported that we could not map</template>
          <template v-if="position.surcharge > 0">
            · {{ usd(position.surcharge) }} of return-billed surcharge, which is not creditable and is not in the net above
          </template>
        </p>

        <p v-if="receiptLine" class="text-xs text-ink-tertiary" data-testid="receipt-line">{{ receiptLine }}</p>

        <p v-for="(note, i) in samsaraNotes" :key="i" class="text-xs text-ink-tertiary">{{ note }}</p>

        <DataTable
          :columns="cols"
          :rows="rows"
          row-key="id"
          empty-text="No miles or fuel recorded for this quarter."
          @row-click="openJurisdiction"
        >
          <template #cell-jurisdiction="{ row }">
            <RouterLink
              :to="jurisdictionLink(String(row.id))"
              class="font-medium text-brand-700 hover:underline"
              @click.stop
            >{{ row.jurisdiction }}</RouterLink>
          </template>
          <template #cell-purchased="{ row }">
            {{ row.purchased }}
            <span v-if="row.fromReceipts" class="block text-xs text-ink-tertiary">incl. {{ row.fromReceipts }} gal from driver-paid receipts</span>
          </template>
        </DataTable>

        <!-- The filing workflow is not built (Q-IF5). Said outright rather than behind a disclosure: the
             first version hid the second sentence behind a "why can't I file from this?" toggle, which
             `lint:ui-adoption` refused as a raw page button — correctly, and the honest fix was to stop
             making a reader click for the caveat rather than to reach for a shared control to hide it. -->
        <p class="text-xs text-ink-tertiary">
          This is a working view, not a filed return — nothing here is submitted to a jurisdiction, and a
          quarter shown today may read differently tomorrow while Samsara is still restating it. Filing
          needs a frozen snapshot of what was asserted and to whom, and that is deliberately not built
          until somebody says they want to file from here rather than manage from here.
        </p>
      </template>
    </QueryState>
  </div>
</template>
