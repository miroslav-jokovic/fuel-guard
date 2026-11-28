<script setup lang="ts">
import { computed } from "vue";
import type { FuelTransaction } from "@silvicom/shared";
import { DataTable, type DataTableColumn } from "@silvicom/ui";
import { useVehiclesQuery } from "@/composables/useVehicles";
import { stationDate } from "@/lib/stationTime";

/**
 * A driver's last twenty fills, on the driver's page. Its own file since 2026-11-28, when the page
 * crossed the 500-line budget by giving this table its phone marks (Q-SM6) and a truck column that
 * names the truck. The page owns the read (its anomaly panel waits on the same fills); this draws it.
 */
const props = defineProps<{ fills: FuelTransaction[]; loading: boolean; failed: boolean; retrying: boolean }>();
const emit = defineEmits<{ retry: [] }>();

const fmt = (iso: string, state: string | null) => stationDate(iso, state);
/**
 * The truck's unit number, not its row id: the column printed the raw UUID at every width until
 * 2026-11-28 (found when this table got its phone marks, Q-SM6). The roster read is the one every
 * vehicle page shares, so this costs no request of its own once a list has loaded it.
 */
const vehiclesQ = useVehiclesQuery();
const unitById = computed(() => new Map((vehiclesQ.data.value ?? []).map((v) => [v.id, v.unit_number])));

// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const columns: DataTableColumn[] = [
  { key: "fueled_at", label: "Date", cellClass: "text-ink-muted", card: "meta" },
  { key: "gallons", label: "Gallons", numeric: true, card: "figure" },
  { key: "computed_mpg", label: "MPG", numeric: true, cellClass: "text-ink-secondary", card: "figure" },
  { key: "vehicle_id", label: "Truck", cellClass: "text-ink-muted", card: "title" },
];
const rows = computed(() => props.fills);
</script>

<template>
  <DataTable
    :columns="columns"
    :rows="rows"
    row-key="id"
    :loading="loading"
    :error="failed ? 'Could not load the fills.' : null"
    :retrying="retrying"
    empty-text="No fills yet."
    @retry="emit('retry')"
  >
    <template #cell-fueled_at="{ row }">{{ fmt(row.fueled_at, row.state ?? null) }}</template>
    <template #cell-gallons="{ value }">{{ value != null ? `${value} gal` : "—" }}</template>
    <template #cell-computed_mpg="{ value }">{{ value != null ? `${value} mpg` : "—" }}</template>
    <template #cell-vehicle_id="{ value }">{{ value ? (unitById.get(String(value)) ?? "—") : "—" }}</template>
  </DataTable>
</template>
