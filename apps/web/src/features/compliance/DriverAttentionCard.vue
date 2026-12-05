<script setup lang="ts">
import { computed } from "vue";
import { dqAttention } from "@silvicom/shared";
import { AppButton as BaseButton, AppCard as BaseCard, QueryState } from "@silvicom/ui";
import { BADGE_BASE, dqItemBadge, toneClass } from "@/lib/badges";
import { formatDate } from "@/lib/format";
import { useDriverFile } from "./useDriverFile";

/**
 * What this driver's file needs first, above the page's tabs (DRIVER-PAGE-REDESIGN-PLAN D-DP5) — the
 * truck page's *Needs attention* card (`UnitAttentionCard`), for a driver.
 *
 * Read from the SAME file the File tab draws (`useDriverFile` → `buildDqFile` → `dqAttention`), so
 * the card and the tab cannot disagree. Three items, worst first (`compareFileAttention`); the rest
 * is one click away on the File tab, which is also where every item is acted on — the card names the
 * problem and opens the place it is fixed, it does not grow a second drawer.
 *
 * A file with nothing wrong is ONE quiet line (the Operations tab's rule, 2026-11-15): a card that
 * says "nothing" in a heading and a body is noise on the page the office opens most.
 */
const props = defineProps<{ driverId: string }>();
const emit = defineEmits<{ openFile: [] }>();

const { loading, errorMessage, retrying, retry, today, file } = useDriverFile(computed(() => props.driverId));
const items = computed(() => dqAttention(file.value, today.value));
const top = computed(() => items.value.slice(0, 3));
const more = computed(() => Math.max(0, items.value.length - top.value.length));

function when(i: (typeof items.value)[number]): string | null {
  if (i.state === "expired" && i.goodUntil) return `Expired ${formatDate(i.goodUntil)}`;
  if (i.state === "expiring" && i.goodUntil) return `Runs out ${formatDate(i.goodUntil)}`;
  return null;
}
</script>

<template>
  <BaseCard data-test="driver-attention">
    <QueryState
      compact
      :loading="loading"
      :error="errorMessage !== null"
      :retrying="retrying"
      loading-text="Checking the file…"
      error-text="Could not check what the file needs."
      @retry="retry"
    >
      <p v-if="!items.length" class="text-sm text-ink-muted">Nothing needs attention. The file is complete.</p>
      <template v-else>
        <div class="flex items-baseline justify-between gap-3">
          <h2 class="text-sm font-semibold text-ink">Needs attention</h2>
          <BaseButton variant="link" size="sm" @click="emit('openFile')">
            {{ more ? `Open the file · ${more} more` : "Open the file" }}
          </BaseButton>
        </div>
        <ul class="mt-3 divide-y divide-edge-subtle">
          <li v-for="i in top" :key="i.key" class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
            <span :class="[BADGE_BASE, toneClass(dqItemBadge(i.state).tone)]">{{ dqItemBadge(i.state).label }}</span>
            <span class="min-w-0 flex-1 text-ink">{{ i.label }}</span>
            <span v-if="when(i)" class="text-xs text-ink-muted">{{ when(i) }}</span>
          </li>
        </ul>
      </template>
    </QueryState>
  </BaseCard>
</template>
