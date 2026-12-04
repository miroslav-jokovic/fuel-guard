<script setup lang="ts">
import { computed, ref, toRef, watch } from "vue";
import {
  AppButton as BaseButton,
  AppSegmentedControl,
  DataTable,
  DataWorkspace,
  FilterBar,
  TablePagination,
  useQueryState,
  type DataTableColumn,
} from "@silvicom/ui";
import { matchesRecordSearch, type OpsPlaybookSettingsView, type Vehicle } from "@silvicom/shared";
import FilterSelect from "@/components/ui/FilterSelect.vue";
import { useVehiclesQuery } from "@/composables/useVehicles";
import { useToastStore } from "@/stores/toast";
import { useSaveOpsSettings } from "./useOpsSettings";

/**
 * The pilot and holdout lists (D-ORC44, D-ORC64, Q-ORC5): which of the company's trucks the check may act on,
 * and which it compares them against. An empty pilot list (and "every truck" off) means the worker reaches no truck;
 * the lists no longer gate the switch (0714, D-ORC50), and no truck may be on both.
 *
 * ONE answer per truck — Pilot, Holdout or neither — so a truck can never be put on both lists here; 0703
 * `ops_save_settings` refuses an overlap too, and its refusal is shown if one ever reaches it. The trucks
 * offered are the company's active ones (0703: `status = 'active'` and not winding down). A truck already on a list
 * that has since gone inactive stays in the table, marked, so it can be taken off.
 *
 * Who is on the lists is the owner's to confirm (Q-ORC5); P2's `selectPilot` proposes the matched pairs from
 * production data, and this page is where the confirmed list is saved.
 */
const props = defineProps<{ view: OpsPlaybookSettingsView }>();
const save = useSaveOpsSettings(toRef(() => props.view.playbook.key));
const vehicles = useVehiclesQuery();
const toast = useToastStore();

type Choice = "none" | "pilot" | "holdout";
const CHOICES = [
  { value: "none", label: "Neither" },
  { value: "pilot", label: "Pilot" },
  { value: "holdout", label: "Holdout" },
] as const;

const draft = ref(new Map<string, Choice>());
function reset(): void {
  const m = new Map<string, Choice>();
  for (const id of props.view.settings.pilotVehicleIds) m.set(id, "pilot");
  for (const id of props.view.settings.holdoutVehicleIds) m.set(id, "holdout");
  draft.value = m;
}
watch(() => [props.view.settings.pilotVehicleIds, props.view.settings.holdoutVehicleIds], reset, { immediate: true });

const choiceOf = (id: string): Choice => draft.value.get(id) ?? "none";
function choose(id: string, c: string): void {
  const m = new Map(draft.value);
  if (c === "none") m.delete(id);
  else m.set(id, c as Choice);
  draft.value = m;
}
const ids = (c: Choice) => [...draft.value].filter(([, x]) => x === c).map(([id]) => id).sort();
const dirty = computed(
  () =>
    ids("pilot").join() !== [...props.view.settings.pilotVehicleIds].sort().join() ||
    ids("holdout").join() !== [...props.view.settings.holdoutVehicleIds].sort().join(),
);

const isActive = (v: Vehicle) => v.status === "active" && v.winding_down !== true;
// The table's state is in the URL (D-US2), scoped so it never collides with the page's own `?playbook=`.
const qs = useQueryState("trucks");
const search = qs.param("q");
const show = qs.param("show", ["pilot", "holdout", "none"]);
const page = qs.page();
const PAGE_SIZE = 20;
const rows = computed(() =>
  (vehicles.data.value ?? [])
    .filter((v) => isActive(v) || draft.value.has(v.id))
    .filter((v) => !show.value || choiceOf(v.id) === show.value)
    .filter((v) => matchesRecordSearch(search.value, { units: [v.unit_number], names: [v.make, v.model], ids: [v.plate] })),
);
watch([search, show], () => (page.value = 1));
function clearFilters(): void {
  search.value = "";
  show.value = "";
}
const pageRows = computed(() => rows.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
const showOptions = [
  { value: "pilot", label: "Pilot" },
  { value: "holdout", label: "Holdout" },
  { value: "none", label: "Neither" },
];

const columns: DataTableColumn[] = [
  { key: "unit_number", label: "Truck", card: "title" },
  { key: "model", label: "Make and model", card: "sentence" },
  { key: "list", label: "List", card: "status" },
];
const truck = (r: unknown) => r as Vehicle;

async function onSave(): Promise<void> {
  try {
    await save.mutateAsync({ pilotVehicleIds: ids("pilot"), holdoutVehicleIds: ids("holdout") });
    toast.success("Pilot and holdout saved");
  } catch (e) {
    toast.error("Could not save the lists", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <DataWorkspace aria-labelledby="ops-lists-heading" data-test="ops-lists">
    <div class="flex flex-wrap items-start justify-between gap-3 px-5 py-4">
      <div>
        <h2 id="ops-lists-heading" class="text-sm font-semibold text-ink">Pilot and holdout</h2>
        <p class="mt-1 text-sm text-ink-muted">
          The check may act only on pilot trucks. Holdout trucks are only watched, so the difference can be measured.
          <span class="font-medium text-ink-secondary" data-test="ops-lists-count">Pilot {{ ids("pilot").length }} · Holdout {{ ids("holdout").length }}</span>
        </p>
      </div>
      <div class="flex gap-2">
        <BaseButton :disabled="!dirty || save.isPending.value" @click="reset">Undo changes</BaseButton>
        <BaseButton variant="primary" :disabled="!dirty || save.isPending.value" data-test="ops-lists-save" @click="onSave">
          {{ save.isPending.value ? "Saving…" : "Save lists" }}
        </BaseButton>
      </div>
    </div>
    <FilterBar
      v-model:search="search"
      embedded
      search-placeholder="Search trucks…"
      :count="rows.length"
      count-label="trucks"
      :active-count="show ? 1 : 0"
      @clear-all="clearFilters"
    >
      <template #filters>
        <FilterSelect v-model="show" label="Show" :options="showOptions" />
      </template>
    </FilterBar>
    <DataTable
      embedded
      :columns="columns"
      :rows="pageRows"
      :loading="vehicles.isLoading.value"
      :error="vehicles.error.value ? 'Could not load the trucks.' : null"
      :retrying="vehicles.isFetching.value"
      empty-text="No active trucks match. Trucks come from the fleet list; only active ones can join a pilot."
      @retry="vehicles.refetch()"
    >
      <template #cell-unit_number="{ row }">
        <span class="font-medium text-ink">{{ truck(row).unit_number }}</span>
        <span v-if="!isActive(truck(row))" class="block text-xs text-caution-700">Not active: take it off the list</span>
      </template>
      <template #cell-model="{ row }">
        <span class="text-ink-secondary">{{ [truck(row).year, truck(row).make, truck(row).model].filter(Boolean).join(" ") }}</span>
      </template>
      <template #cell-list="{ row }">
        <AppSegmentedControl
          :model-value="choiceOf(truck(row).id)"
          :options="CHOICES"
          :label="`List for truck ${truck(row).unit_number}`"
          :data-test="`ops-list-${truck(row).unit_number}`"
          @update:model-value="choose(truck(row).id, $event)"
        />
      </template>
      <template #footer>
        <TablePagination :page="page" :page-size="PAGE_SIZE" :total="rows.length" @update:page="page = $event" />
      </template>
    </DataTable>
  </DataWorkspace>
</template>
