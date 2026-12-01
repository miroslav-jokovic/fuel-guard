<script setup lang="ts">
import { computed } from "vue";
import { formatDisplayDateTime, IDLE_TEXT_FIRST_AT_MIN, IDLE_TEXT_MAX_PER_DRIVER_DAY, IDLE_TEXT_MODE_LABELS, IDLE_TEXT_MODES, type IdleTextModeValue } from "@silvicom/shared";
import { AppCard as BaseCard, AppRadioGroup, QueryState } from "@silvicom/ui";
import { useToastStore } from "@/stores/toast";
import { useIdleTextStatus, useSaveIdleTextMode } from "./useIdleTextSwitch";

/**
 * Idle texts to drivers — Off / Watch / On (IDLE-TEXTS-PLAN IT5, D-IT7). Watch is where it starts and
 * where the 7-day review is read from (D-IT9); On is offered only once the driver number is set up on the
 * server, which it is only after the carriers approved its filing (D-IT10) — the API refuses it otherwise,
 * and the choice says why rather than failing on Save.
 */
const status = useIdleTextStatus();
const save = useSaveIdleTextMode();
const toast = useToastStore();

const DESCRIPTIONS: Record<IdleTextModeValue, string> = {
  off: "No stop is watched and nothing is recorded.",
  watch: "Every idling stop is listed on Follow-ups › Idling with the text it would have sent. Nothing goes to a driver.",
  on: `The driver gets a text after ${IDLE_TEXT_FIRST_AT_MIN} minutes of idling while parked, at most ${IDLE_TEXT_MAX_PER_DRIVER_DAY} a day, only if they agreed to texts.`,
};
const lineReady = computed(() => status.data.value?.lineReady === true);
const options = computed(() =>
  IDLE_TEXT_MODES.map((m) => ({
    value: m,
    label: IDLE_TEXT_MODE_LABELS[m],
    description: m === "on" && !lineReady.value ? "Not available yet: the driver number waits on the carriers' approval." : DESCRIPTIONS[m],
    disabled: m === "on" && !lineReady.value && status.data.value?.mode !== "on",
  })),
);
const who = computed(() => {
  const s = status.data.value;
  if (!s?.updatedAt) return "Watch since idle texts were added. Nobody has changed it.";
  return `Set to ${IDLE_TEXT_MODE_LABELS[s.mode]} ${formatDisplayDateTime(s.updatedAt)}${s.updatedByName ? ` by ${s.updatedByName}` : ""}.`;
});

async function onChoose(next: string | number | boolean | undefined): Promise<void> {
  const mode = next as IdleTextModeValue;
  if (mode === status.data.value?.mode) return;
  try {
    await save.mutateAsync(mode);
    toast.success(`Idle texts set to ${IDLE_TEXT_MODE_LABELS[mode]}`);
  } catch (e) {
    toast.error("Could not change idle texts", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <QueryState
    :loading="status.isLoading.value"
    :error="status.isError.value ? status.error.value : null"
    :retrying="status.isFetching.value"
    loading-text="Loading the idle text setting…"
    error-text="Could not load the idle text setting."
    @retry="status.refetch()"
  >
    <BaseCard as="section" data-testid="idle-texts-switch">
      <h3 class="text-sm font-semibold text-ink">Idle texts to drivers</h3>
      <p class="mt-1 text-sm text-ink-muted">A text to the driver when a parked truck idles. Stops at a pickup or delivery, on a break, in extreme weather or at the yard are held.</p>
      <div class="mt-4">
        <AppRadioGroup
          :model-value="status.data.value?.mode"
          :options="options"
          legend="Idle texts to drivers"
          :disabled="save.isPending.value"
          @update:model-value="onChoose"
        />
      </div>
      <p class="mt-3 text-xs text-ink-muted" data-testid="idle-texts-who">{{ who }}</p>
    </BaseCard>
  </QueryState>
</template>
