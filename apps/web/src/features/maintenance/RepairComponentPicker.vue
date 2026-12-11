<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { FleetpalComponentChoice } from "@silvicom/shared";
import { AppCombobox } from "@silvicom/ui";
import { useFleetpalComponentSearch } from "@/features/maintenance/useRepairWorkOrders";

/**
 * The part a repair is filed under in FleetPal (audit W#6, board orders-v 13): every job FleetPal takes names a VMRS
 * component (D-RW10), so a worker's draft that could not pick one waits in "Needs details" until a person does. The
 * shared server-filtered combobox over lane F's live search (`GET /api/maintenance/fleetpal/components`, PR 3275),
 * debounced as the shop picker beside it (`RepairStorePicker`).
 *
 * The words are licensed TMC material (D-FP8): FleetPal answers them per search and nothing keeps them, so a line that
 * already holds a component has only its id to show until a search names it again. The line keeps the id alone.
 */
const props = defineProps<{ id?: string; modelValue: string | null }>();
const emit = defineEmits<{ "update:modelValue": [componentId: string] }>();

const query = ref("");
const debounced = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;
watch(query, (value) => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => (debounced.value = value), 300);
});
onBeforeUnmount(() => timer && clearTimeout(timer));

const search = useFleetpalComponentSearch(debounced);
// The last choice made here keeps its words while this drawer is open, so the field still names it after the search
// moves on; a component chosen earlier (by a worker, or in a past edit) shows its id.
const picked = ref<FleetpalComponentChoice | null>(null);
const label = (c: FleetpalComponentChoice) => `${c.code} · ${c.description}`;
const options = computed(() => {
  const found = search.data.value?.components ?? [];
  const chosen = props.modelValue;
  const known = picked.value && picked.value.id === chosen ? picked.value : null;
  const head = chosen && !found.some((c) => c.id === chosen) ? [{ value: chosen, label: known ? label(known) : `Chosen part (FleetPal id ${chosen})` }] : [];
  return [...head, ...found.map((c) => ({ value: c.id, label: label(c) }))];
});
const emptyText = computed(() => {
  if (search.isError.value) return "The search failed. Try again.";
  if (debounced.value.trim().length < 2) return "Type at least two letters of the part's name.";
  if (search.data.value && !search.data.value.connected) return "FleetPal is not connected for this company.";
  return "No part found.";
});

function choose(id: string): void {
  const c = search.data.value?.components.find((x) => x.id === id);
  if (c) picked.value = c;
  emit("update:modelValue", id);
}
</script>

<template>
  <AppCombobox
    :id="id"
    :model-value="modelValue ?? ''"
    :options="options"
    :loading="search.isFetching.value"
    :empty-text="emptyText"
    placeholder="Search FleetPal's parts, e.g. brake chamber…"
    server-filtered
    data-test="repair-component-search"
    @update:query="query = $event"
    @update:model-value="choose"
  />
</template>
