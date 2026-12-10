<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { RepairVendorPlaceDto } from "@silvicom/shared";
import { AppCombobox } from "@silvicom/ui";
import { useRepairStoreSearch } from "@/features/maintenance/useRepairWorkOrders";
import { repairPlaceLabel } from "@/features/maintenance/repairWorkOrderWords";

/**
 * The FleetPal repair shop of a draft's "Where" (audit W#7; MAIN's answer Q6 of 2026-12-10), searched: the shared
 * server-filtered combobox over `GET …/repair-work-orders/stores`, which reads fleetpal's own list of live repair
 * stores — the same list the save checks the store against, so nothing offered here is refused there. The debounce
 * is this lookup's, as in `PlaceSearchField.vue`.
 */
const props = defineProps<{ id?: string; modelValue: RepairVendorPlaceDto | null }>();
const emit = defineEmits<{ "update:modelValue": [store: RepairVendorPlaceDto] }>();

const query = ref("");
const debounced = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;
watch(query, (value) => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => (debounced.value = value), 300);
});
onBeforeUnmount(() => timer && clearTimeout(timer));

const search = useRepairStoreSearch(debounced);
const label = (s: RepairVendorPlaceDto) => repairPlaceLabel({ workPlace: "vendor", vendorPlace: s, fleetpalVendorLocationId: s.fleetpalId });
// The chosen store stays among the options, so the field keeps showing its name after the search moves on.
const stores = computed(() => {
  const found = search.data.value ?? [];
  const chosen = props.modelValue;
  return chosen && !found.some((s) => s.fleetpalId === chosen.fleetpalId) ? [chosen, ...found] : found;
});
const options = computed(() => stores.value.map((s) => ({ value: s.fleetpalId, label: label(s) })));
const emptyText = computed(() =>
  search.isError.value ? "The search failed. Try again." : debounced.value.trim().length < 2 ? "Type at least two letters." : "No repair shop found.",
);

function choose(id: string): void {
  const store = stores.value.find((s) => s.fleetpalId === id);
  if (store) emit("update:modelValue", store);
}
</script>

<template>
  <AppCombobox
    :id="id"
    :model-value="modelValue?.fleetpalId ?? ''"
    :options="options"
    :loading="search.isFetching.value"
    :empty-text="emptyText"
    placeholder="Search by shop, chain or town…"
    server-filtered
    data-test="repair-store-search"
    @update:query="query = $event"
    @update:model-value="choose"
  />
</template>
