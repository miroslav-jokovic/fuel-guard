<script setup lang="ts">
import { formatDisplayDateTime, type BriefingKind } from "@silvicom/shared";
import { AppCard as BaseCard, AppSwitch, QueryState } from "@silvicom/ui";
import { useToastStore } from "@/stores/toast";
import { useBriefingSending, useSaveBriefingSending } from "./useAlertRouting";

/**
 * Whether the daily and the weekly operations briefing are sent at all (0727). Both start OFF — owner
 * ruling 2026-12-06, "stop sending these emails by default" — so a carrier is never mailed a summary nobody
 * there asked for. Who receives a briefing that is on is the card below each switch (its alert route); the
 * switch is the only way to stop one, because a route cannot be saved with nobody on it.
 */
const status = useBriefingSending();
const save = useSaveBriefingSending();
const toast = useToastStore();

const ROWS: { kind: BriefingKind; title: string; when: string }[] = [
  { kind: "daily", title: "Send the daily briefing", when: "Every morning at 7:00, about yesterday." },
  { kind: "weekly", title: "Send the weekly briefing", when: "Mondays at 7:00, last week against the week before." },
];

const who = (kind: BriefingKind): string => {
  const s = status.data.value?.[kind];
  if (!s?.updatedAt) return "Off — never switched on.";
  return `${s.on ? "Switched on" : "Switched off"} ${formatDisplayDateTime(s.updatedAt)}${s.updatedByName ? ` by ${s.updatedByName}` : ""}.`;
};
const on = (kind: BriefingKind): boolean => status.data.value?.[kind].on === true;

async function onToggle(kind: BriefingKind, next: boolean): Promise<void> {
  try {
    await save.mutateAsync({ kind, on: next });
    toast.success(`The ${kind} briefing is ${next ? "switched on" : "switched off"}`);
  } catch (e) {
    toast.error("Could not save whether the briefing is sent", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <QueryState
    :loading="status.isLoading.value"
    :error="status.isError.value ? status.error.value : null"
    :retrying="status.isFetching.value"
    loading-text="Loading whether the briefings are sent…"
    error-text="Could not load whether the briefings are sent."
    @retry="status.refetch()"
  >
    <BaseCard as="section" data-testid="briefing-sending-switch" class="space-y-4">
      <div v-for="row in ROWS" :key="row.kind" class="flex items-start justify-between gap-4">
        <div class="space-y-1">
          <h3 class="text-sm font-semibold text-ink">{{ row.title }}</h3>
          <p class="text-sm text-ink-muted">{{ row.when }}</p>
          <p class="text-xs text-ink-muted" :data-testid="`briefing-sending-who-${row.kind}`">{{ who(row.kind) }}</p>
        </div>
        <AppSwitch :model-value="on(row.kind)" :label="row.title" :disabled="save.isPending.value" @update:model-value="(v: boolean) => onToggle(row.kind, v)" />
      </div>
    </BaseCard>
  </QueryState>
</template>
