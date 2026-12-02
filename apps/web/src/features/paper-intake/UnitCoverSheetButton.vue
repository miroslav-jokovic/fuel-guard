<script setup lang="ts">
import { AppIcon, AppButton as BaseButton } from "@silvicom/ui";
import { PrinterIcon } from "@silvicom/ui/icons";
import { UNIT_COVER_SHEETS_MAX } from "@silvicom/shared";
import { useToastStore } from "@/stores/toast";
import { useUnitCoverSheets } from "./unitCoverSheets";

/**
 * "Print scan cover sheets" for the trucks or trailers ticked on their list (UNIT-PAPER-INTAKE-PLAN UPI2,
 * Q-UPI1 (a)): one page per unit, to go on top of that unit's papers before the stack is scanned. One
 * component for both lists, so the two pages carry one line each and cannot drift apart.
 *
 * Shown inside each page's bulk bar, which is already shown only to `equipment: manage`
 * (`session.can('equipment')`) — the gate `POST /api/compliance/unit-cover-sheets` asks — so nobody is
 * offered a button the API refuses.
 */
const props = defineProps<{ subject: "tractor" | "trailer"; ids: readonly string[] }>();
const toast = useToastStore();
const sheets = useUnitCoverSheets();
const word = props.subject === "tractor" ? "truck" : "trailer";

async function print(): Promise<void> {
  const ids = [...props.ids];
  if (ids.length === 0) return;
  if (ids.length > UNIT_COVER_SHEETS_MAX) {
    toast.error("Too many at once", `Print at most ${UNIT_COVER_SHEETS_MAX} cover sheets at a time.`);
    return;
  }
  try {
    await sheets.print(props.subject === "tractor" ? { tractorIds: ids } : { trailerIds: ids });
    toast.success(
      "Cover sheets ready",
      `Print ${ids.length === 1 ? "it" : `all ${ids.length}`} and put each one on top of that ${word}'s papers before scanning.`,
    );
  } catch (e) {
    toast.error("Could not make the cover sheets", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <BaseButton variant="secondary" size="sm" :disabled="sheets.printing.value" @click="print">
    <AppIcon :icon="PrinterIcon" class="size-4" aria-hidden="true" />
    {{ sheets.printing.value ? "Preparing…" : "Print scan cover sheets" }}
  </BaseButton>
</template>
