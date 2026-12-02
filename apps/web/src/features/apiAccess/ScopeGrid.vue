<script setup lang="ts">
import { computed } from "vue";
import { AppCheckbox } from "@silvicom/ui";
import type { AppSection } from "@silvicom/shared";
import { blockedReason, gridRows, setRead, setWrite, type Levels, type Reach } from "./scopeGrid";

/**
 * Section × Read/Write (INTEGRATION-API-PLAN D-API17) — Samsara's scope list, in our sections.
 *
 * A list of rows, not a table: three columns of which two are a checkbox each read better as a line per
 * section on a phone than as a grid that scrolls sideways. Every rule — untick-only, Write ticks Read,
 * the disabled box's reason — is `scopeGrid.ts`'s; this file draws them.
 *
 * `asked` is a request's own grid (D-API19): an approving admin may change it, and a box ticked beyond
 * what was asked is marked "widened" where it stands, never silently.
 */
const props = defineProps<{
  role: string;
  max: Reach;
  modelValue: Levels;
  readonly?: boolean;
  asked?: Levels | null;
}>();
const emit = defineEmits<{ "update:modelValue": [value: Levels] }>();

const rows = computed(() => gridRows(props.max, props.modelValue));
const RANK = { none: 0, view: 1, manage: 2 } as const;

function reason(row: (typeof rows.value)[number]): string | null {
  return blockedReason(props.role, row, "read") ?? blockedReason(props.role, row, "write");
}
const widened = (s: AppSection) => !!props.asked && RANK[props.modelValue[s]] > RANK[props.asked[s]];

const read = (s: AppSection, on: boolean) => emit("update:modelValue", setRead(props.max, props.modelValue, s, on));
const write = (s: AppSection, on: boolean) => emit("update:modelValue", setWrite(props.max, props.modelValue, s, on));
</script>

<template>
  <ul class="divide-y divide-edge-subtle rounded-surface ring-1 ring-edge-subtle" aria-label="What this token may read and change">
    <li v-for="row in rows" :key="row.section" class="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2">
      <div class="min-w-0 flex-1">
        <p class="text-sm font-medium text-ink">
          {{ row.label }}
          <span v-if="widened(row.section)" class="ml-1 text-xs font-medium text-warning-700">widened</span>
        </p>
        <p v-if="reason(row)" class="text-xs text-ink-muted">{{ reason(row) }}</p>
      </div>
      <AppCheckbox
        :model-value="row.level !== 'none'"
        :disabled="readonly || row.max === 'none'"
        :label="`Read`"
        :aria-label="`Read ${row.label}`"
        @update:model-value="read(row.section, $event)"
      />
      <AppCheckbox
        :model-value="row.level === 'manage'"
        :disabled="readonly || row.max !== 'manage'"
        :label="`Write`"
        :aria-label="`Write ${row.label}`"
        @update:model-value="write(row.section, $event)"
      />
    </li>
  </ul>
</template>
