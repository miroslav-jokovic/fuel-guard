<script setup lang="ts">
import { computed, watch } from "vue";
import {
  AppCallout,
  FilterBar,
  DataTable,
  TablePagination,
  DataWorkspace,
  type DataTableColumn,
  useQueryState,
} from "@silvicom/ui";
import GatedLink from "@/components/GatedLink.vue";
import { useReeferCoverage } from "@/features/fuel/useReeferCoverage";
import { useVehiclesQuery } from "@/composables/useVehicles";
import { useTrailersQuery } from "@/composables/useTrailers";
import { gpsPairingNote } from "@/lib/trailerPairingNote";
import { useDriversQuery } from "@/composables/useDrivers";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import PageHeader from "@/components/ui/PageHeader.vue";
import { formatDate } from "@/lib/format";
import { matchesRecordSearch } from "@silvicom/shared";

const { data, isLoading, isError, refetch, isFetching } = useReeferCoverage();
const { data: vehicles } = useVehiclesQuery();
const { data: trailers } = useTrailersQuery();
const { data: drivers } = useDriversQuery();

const unit = (id: string) => vehicles.value?.find((v) => v.id === id)?.unit_number ?? id;
const driverName = (id: string | null) => (id ? (drivers.value?.find((d) => d.id === id)?.full_name ?? "—") : "—");
const median = computed(() => data.value?.fleetMedianSharePct ?? null);

// Only reefer-active trucks (bought ULSR in the window). Sorted by reefer gallons (from the aggregator).
const activeAll = computed(() => (data.value?.perTruck ?? []).filter((t) => t.reeferActive));

/**
 * Reefer trailers CURRENTLY paired to each truck (Samsara/manual assignment). Keyed by vehicle id.
 * This is the present pairing, not the pairing at each historical fill — so it identifies the likely
 * trailer, and flags the ambiguous case (2+ reefers) where fuel can't be attributed to one trailer.
 */
const reefersByVehicle = computed(() => {
  const map = new Map<string, { unit_number: string; reefer_tank_capacity_gal: number; note: string | null }[]>();
  for (const tr of trailers.value ?? []) {
    if (!tr.is_reefer || tr.status === "retired" || !tr.assigned_vehicle_id) continue;
    const list = map.get(tr.assigned_vehicle_id) ?? [];
    list.push({ unit_number: tr.unit_number, reefer_tank_capacity_gal: Number(tr.reefer_tank_capacity_gal), note: gpsPairingNote(tr) });
    map.set(tr.assigned_vehicle_id, list);
  }
  return map;
});

/** Trailer identity cell: the paired reefer's unit #, "unpaired" when none, or ambiguous when 2+. */
function trailerFor(vehicleId: string): { text: string; tone: string; title: string; note?: string | null } {
  const list = reefersByVehicle.value.get(vehicleId) ?? [];
  if (list.length === 0) return { text: "unpaired", tone: "text-warning-600", title: "No reefer trailer is assigned to this truck in the fleet list." };
  // The pairing's age is shown, not hidden (TRAILER-LINK-PLAN TL4): it is what the GPS last saw, and on
  // 2026-10-19 that was two months ago.
  if (list.length === 1) return { text: list[0]!.unit_number, tone: "text-ink font-medium", title: "Reefer trailer currently paired to this truck.", note: list[0]!.note };
  return {
    text: list.map((t) => t.unit_number).join(", "),
    tone: "text-warning-600 font-medium",
    title: "Multiple reefer trailers are assigned — fuel can't be attributed to one trailer, so the reefer capacity checks stay off for this truck.",
  };
}
/** Tank capacity only when the pairing is unambiguous (exactly one reefer trailer). */
function tankCapFor(vehicleId: string): number | null {
  const list = reefersByVehicle.value.get(vehicleId) ?? [];
  return list.length === 1 ? list[0]!.reefer_tank_capacity_gal : null;
}

// ── Search + pairing filter (standard toolbar) ───────────────────────────────
// Both live in the URL (D-US2), so reload, a pasted link and Back from a truck keep the list. So does
// the page (D-US8, below); the table has no sort, so there is nothing else of the list's to keep.
const qs = useQueryState();
const search = qs.param("search");
const pairingOptions = [
  { value: "", label: "All pairings" },
  { value: "paired", label: "Paired (1 reefer)" },
  { value: "unpaired", label: "Unpaired" },
  { value: "ambiguous", label: "Ambiguous (2+ reefers)" },
];
const pairing = qs.param("pairing", pairingOptions.map((o) => o.value).filter(Boolean)); // '' = all
const pairingOf = (vehicleId: string) => {
  const n = (reefersByVehicle.value.get(vehicleId) ?? []).length;
  return n === 0 ? "unpaired" : n === 1 ? "paired" : "ambiguous";
};
// True once at least one reefer-active truck has a reefer trailer paired to it. When false, the pairing data
// is missing entirely (no Samsara auto-pairing + nothing assigned manually) — surface how to fix it.
const anyReeferPaired = computed(() => activeAll.value.some((t) => reefersByVehicle.value.has(t.vehicleId)));
const activeFilterCount = computed(() => (pairing.value ? 1 : 0) + (search.value.trim() ? 1 : 0));
function resetFilters() {
  qs.set({ search: undefined, pairing: undefined });
}
const active = computed(() => {
  const q = search.value;
  return activeAll.value.filter((t) => {
    if (pairing.value && pairingOf(t.vehicleId) !== pairing.value) return false;
    // The fleet's one search rule (small-screen page audit 2026-11-28), here since the 2026-12-06 search
    // audit: a hand-rolled substring found truck 1676 for "676" and reefer R535965 never by "535965".
    return matchesRecordSearch(q, {
      names: [driverName(t.primaryDriverId)],
      units: [unit(t.vehicleId), ...(reefersByVehicle.value.get(t.vehicleId) ?? []).map((r) => r.unit_number)],
    });
  });
});

// D-US8: the list pages like every list with a toolbar. A filter change returns to page 1 — the rows
// arriving do not, or a pasted ?page=2 would be lost on load; the clamp pulls the page back when the
// 90-day window's next refresh leaves fewer pages than the one showing.
const PAGE_SIZE = 20;
const page = qs.page();
watch([search, pairing], () => (page.value = 1));
watch(active, (rows) => {
  const maxPage = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  if (page.value > maxPage) page.value = maxPage;
});
const pageRows = computed(() => active.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));

const usd = (n: number) => n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const shortDate = (iso: string | null) => formatDate(iso);

/** Flag trucks whose reefer share is far from the fleet baseline (informational, not an alert). */
function shareTone(pct: number): string {
  const m = median.value;
  if (m == null) return "text-ink-secondary";
  if (pct < m * 0.4) return "text-warning-600"; // much less reefer than peers
  if (pct > m * 2) return "text-info-700"; // much more reefer than peers
  return "text-ink-secondary";
}
function staleTone(days: number | null): string {
  return days != null && days > 7 ? "text-warning-600 font-medium" : "text-ink-secondary";
}

// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const columns: DataTableColumn[] = [
  { key: "vehicleId", label: "Truck", cellClass: "font-medium text-ink", card: "title" },
  { key: "trailer", label: "Reefer trailer", card: "sentence" },
  { key: "tankCap", label: "Tank cap", numeric: true, cellClass: "text-ink-secondary", card: "detail" },
  { key: "reeferGal", label: "Reefer gal", numeric: true, cellClass: "text-ink-secondary", card: "figure" },
  { key: "reeferFills", label: "Fills", numeric: true, cellClass: "text-ink-secondary", card: "detail" },
  { key: "avgGalPerFill", label: "Avg / fill", numeric: true, cellClass: "text-ink-secondary", card: "detail" },
  { key: "reeferSpend", label: "Reefer spend", numeric: true, cellClass: "text-ink-secondary", card: "detail" },
  { key: "reeferSharePct", label: "Share", numeric: true, card: "figure" },
  { key: "vsFleet", label: "vs fleet", numeric: true, cellClass: "text-ink-muted", card: "detail" },
  { key: "avgCadenceDays", label: "Cadence", numeric: true, cellClass: "text-ink-secondary", card: "detail" },
  { key: "lastReeferAt", label: "Last reefer", cellClass: "text-ink-secondary", card: "meta" },
  { key: "daysSinceReefer", label: "Days since", numeric: true, card: "figure" },
  { key: "primaryDriverId", label: "Primary driver", cellClass: "text-ink-secondary", card: "sentence" },
];
</script>

<template>
  <div class="space-y-6">
    <PageHeader>
      Reefer (ULSR) fuel by truck over the last 90 days<template v-if="median != null"> — fleet median {{ median }}% reefer share</template>.
    </PageHeader>

    <!-- No reefer↔truck pairing data at all → tell the user how to establish it. -->
    <AppCallout v-if="!isLoading && !isError && activeAll.length && !anyReeferPaired" tone="warning">
      <span class="block">No reefer trailers are paired to trucks yet.</span>
      <span class="mt-0.5 block font-normal">
        Reefer fuel can't be attributed to a specific trailer until each reefer is identified and paired. On the
        <!-- SP5: text where Trailers (`equipment` view) does not open; this page is a Settings screen. -->
        <GatedLink to="/trailers" class="font-medium underline">Trailers</GatedLink> page, mark each refrigerated
        trailer as a reefer and set its paired tractor. Samsara auto-pairs trailers that have a powered Asset
        Gateway; trucks/reefers without one must be paired manually here.
      </span>
    </AppCallout>

    <DataWorkspace>
      <FilterBar
        v-model:search="search"
        embedded
        search-placeholder="Search truck, trailer or driver…"
        :count="active.length"
        count-label="trucks"
        :active-count="activeFilterCount"
        @clear-all="resetFilters"
      >
      <template #filters>
        <FilterSelect v-model="pairing" label="Pairing" :options="pairingOptions" />
      </template>
      </FilterBar>

      <DataTable
        embedded
        :columns="columns"
        :rows="pageRows"
        row-key="vehicleId"
        :loading="isLoading"
        :error="isError ? 'Could not load the reefer coverage.' : null"
        :retrying="isFetching"
        empty-text="No reefer (ULSR) fuel purchases in the last 90 days."
        @retry="refetch"
      >
      <template #cell-vehicleId="{ row }">{{ unit(row.vehicleId) }}</template>
      <template #cell-trailer="{ row }">
        <span :class="trailerFor(row.vehicleId).tone" :title="trailerFor(row.vehicleId).title">{{ trailerFor(row.vehicleId).text }}</span>
        <span v-if="trailerFor(row.vehicleId).note" class="block text-xs text-ink-tertiary">{{ trailerFor(row.vehicleId).note }}</span>
      </template>
      <template #cell-tankCap="{ row }">{{ tankCapFor(row.vehicleId) != null ? tankCapFor(row.vehicleId) + " gal" : "—" }}</template>
      <template #cell-reeferGal="{ value }">{{ value.toLocaleString() }}</template>
      <template #cell-avgGalPerFill="{ value }">{{ value.toLocaleString() }}</template>
      <template #cell-reeferSpend="{ value }">{{ usd(value) }}</template>
      <template #cell-reeferSharePct="{ value }">
        <span class="font-medium" :class="shareTone(value)">{{ value }}%</span>
      </template>
      <template #cell-vsFleet="{ row }">
        <span v-if="median != null">{{ row.reeferSharePct > median ? "+" : "" }}{{ Math.round(row.reeferSharePct - median) }} pts</span>
        <span v-else>—</span>
      </template>
      <template #cell-avgCadenceDays="{ value }">{{ value != null ? "~" + value + "d" : "—" }}</template>
      <template #cell-lastReeferAt="{ value }">{{ shortDate(value) }}</template>
      <template #cell-daysSinceReefer="{ value }">
        <span :class="staleTone(value)">{{ value ?? "—" }}</span>
      </template>
      <template #cell-primaryDriverId="{ row }">{{ driverName(row.primaryDriverId) }}</template>
      <template #footer>
        <TablePagination :page="page" :page-size="PAGE_SIZE" :total="active.length" :loading="isFetching" @update:page="page = $event" />
      </template>
      </DataTable>
    </DataWorkspace>
  </div>
</template>
