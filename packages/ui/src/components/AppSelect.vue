<script setup lang="ts">
import { computed, useAttrs } from "vue";
import { useTouchTargets } from "../touchTargets";
import AppIcon from "./AppIcon.vue";
import { ChevronDownIcon } from "../icons";

defineOptions({ inheritAttrs: false });
/** 36 px, or 48 inside a thumb-pressed layout (`touchTargets.ts`), as `AppInput`. */
const touchTargets = useTouchTargets();

export type SelectValue = string | number | undefined | null;
export interface SelectOption {
  value: SelectValue;
  label: string;
  disabled?: boolean;
}

const props = withDefaults(
  defineProps<{
    modelValue: SelectValue;
    options: SelectOption[];
    placeholder?: string;
    disabled?: boolean;
    invalid?: boolean;
  }>(),
  { placeholder: "Select…", disabled: false, invalid: false },
);
const emit = defineEmits<{ "update:modelValue": [value: SelectValue] }>();

/**
 * The chevron is OUR icon, not the browser's. A native `<select>` draws its own arrow flush against
 * the right edge whatever the padding says (2026-11-29, Follow-ups "Sort" control), and it differs
 * per browser and OS. So the select drops its native look (`appearance-none`) and the same
 * `ChevronDownIcon` every `FilterSelect` trigger shows sits inside the `pr-8` gutter. Layout classes
 * a caller passes (`w-36`, `max-w-xs`, `min-w-48 flex-1`) size the WRAPPER, so the icon follows the
 * box; every other attribute (`id`, `aria-*`, `name`) still lands on the `<select>` itself.
 */
const attrs = useAttrs();
const selectAttrs = computed(() => {
  const { class: _class, style: _style, ...rest } = attrs;
  return rest;
});

function update(raw: string) {
  const option = props.options.find((candidate) => String(candidate.value ?? "") === raw);
  emit("update:modelValue", option?.value ?? null);
}
</script>

<template>
  <span class="relative block w-full" :class="attrs.class" :style="attrs.style">
    <select
      v-bind="selectAttrs"
      :value="modelValue ?? ''"
      :disabled="disabled"
      class="block w-full appearance-none rounded-control border-0 bg-surface px-3 pr-8 text-base text-ink ring-1 ring-inset focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-disabled sm:text-sm"
      :class="[
        touchTargets ? 'h-12' : 'h-9',
        invalid ? 'ring-danger-600 focus:ring-danger-600' : 'ring-edge-control focus:ring-focus-ring',
      ]"
      @change="update(($event.target as HTMLSelectElement).value)"
    >
      <option v-if="placeholder" value="" disabled>{{ placeholder }}</option>
      <option
        v-for="option in options"
        :key="String(option.value)"
        :value="String(option.value ?? '')"
        :disabled="option.disabled"
      >
        {{ option.label }}
      </option>
    </select>
    <AppIcon
      :icon="ChevronDownIcon"
      class="pointer-events-none absolute right-2.5 top-1/2 size-4 -translate-y-1/2"
      :class="disabled ? 'text-ink-disabled' : 'text-ink-tertiary'"
      aria-hidden="true"
    />
  </span>
</template>
