<script setup lang="ts">
import { computed } from "vue";
import { DataTable, StatCard, type DataTableColumn } from "@silvicom/ui";
import { FOLLOW_UP_CATEGORY_LABELS, type OperationsCaseCounts } from "@silvicom/shared";
import { useOpens } from "@/composables/useOpens";
import { CASE_COLOUR_TONE, type BadgeTone } from "@/lib/badges";
import { COLOUR_ORDER, colourLabel, deskLink } from "./overviewWords";

/**
 * Open cases by colour and category on the Operations page (D-ORC28, D-ORC9). The colours are the desk's own
 * (`caseColour` on the desk's rows, server side), so a number here is the number of lines the desk paints that
 * colour. Each category links to its desk opened on that category — the desk stays the only place a case is worked —
 * shown only when that desk opens for this reader (`useOpens`).
 */
const props = defineProps<{ cases: readonly OperationsCaseCounts[] }>();
const opens = useOpens();

const totals = computed(() => Object.fromEntries(COLOUR_ORDER.map((c) => [c, props.cases.reduce((n, r) => n + r.colours[c], 0)])) as Record<(typeof COLOUR_ORDER)[number], number>);
// The verdict colour of a non-zero tile, from the desk's own tone for that colour; a zero takes none.
const TONE_TEXT: Partial<Record<BadgeTone, string>> = { danger: "text-danger-600", caution: "text-caution-600" };
const valueTone = (c: (typeof COLOUR_ORDER)[number]) => (totals.value[c] > 0 ? TONE_TEXT[CASE_COLOUR_TONE[c]] : undefined);

const columns: DataTableColumn[] = [
  { key: "category", label: "Category", card: "title" },
  ...COLOUR_ORDER.map((c) => ({ key: c, label: colourLabel(c), numeric: true, card: "figure" as const })),
];
const r = (row: unknown) => row as OperationsCaseCounts;
</script>

<template>
  <div class="space-y-4">
    <div class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4" data-test="ops-case-totals">
      <StatCard v-for="c in COLOUR_ORDER" :key="c" :label="colourLabel(c)" :value="totals[c]" :value-tone="valueTone(c)" />
    </div>
    <!-- ui-adoption: unpaged — one row per case category, five in the contract. -->
    <DataTable :columns="columns" :rows="[...cases]" row-key="category" empty-text="No case categories to count." data-test="ops-cases">
      <template #cell-category="{ row }">
        <RouterLink v-if="opens(deskLink(r(row).category))" :to="deskLink(r(row).category)" class="font-medium text-link hover:text-link-hover">
          {{ FOLLOW_UP_CATEGORY_LABELS[r(row).category] }}
        </RouterLink>
        <span v-else class="font-medium text-ink">{{ FOLLOW_UP_CATEGORY_LABELS[r(row).category] }}</span>
      </template>
      <template v-for="c in COLOUR_ORDER" :key="c" #[`cell-${c}`]="{ row }">{{ r(row).colours[c] }}</template>
    </DataTable>
  </div>
</template>
