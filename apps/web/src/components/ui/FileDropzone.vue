<script setup lang="ts">
import { AppIcon } from "@silvicom/ui";
import {
  ArrowUpTrayIcon,
} from "@silvicom/ui/icons";
import { ref } from "vue";

/**
 * Drag-and-drop upload area (click / Enter / Space to browse). Emits the
 * chosen File list; the parent owns parsing and validation. `accept` is the
 * input's own comma list — extensions (`.csv`), mimes (`application/pdf`) and
 * wildcards (`image/*`) — used for both the picker and a drop-time filter that
 * matches it the way the picker does: a dropped file passes on its name OR its
 * type. Matching names only threw away a dropped `.jfif` photo under
 * `image/*` without a word.
 */
const props = withDefaults(
  defineProps<{
    accept?: string;
    multiple?: boolean;
    disabled?: boolean;
    /** Headline, e.g. "Drag & drop your EFS reports here" */
    label?: string;
    hint?: string;
    busy?: boolean;
    busyLabel?: string;
    /**
     * A missing paper's card IS the drop target (DRIVER-PAGE-REDESIGN-PLAN §5): the same drop and
     * browse behaviour, drawn as a small left-aligned box whose content the caller gives in the
     * default slot (the paper's name and state). The browse button then needs `buttonLabel`, because
     * the slot's text names the paper, not the action.
     */
    compact?: boolean;
    buttonLabel?: string;
  }>(),
  {
    accept: undefined,
    multiple: false,
    disabled: false,
    label: "Drag & drop files here",
    hint: undefined,
    busy: false,
    busyLabel: "Reading…",
    compact: false,
    buttonLabel: undefined,
  },
);
const emit = defineEmits<{ files: [files: File[]] }>();

const inputRef = ref<HTMLInputElement | null>(null);
const dragging = ref(0); // counter — dragenter/leave fire for every child

const tokens = () =>
  (props.accept ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);

function acceptFile(f: File): boolean {
  const allowed = tokens();
  if (!allowed.length) return true;
  const name = f.name.toLowerCase();
  const type = f.type.toLowerCase();
  return allowed.some((t) =>
    t.startsWith(".") ? name.endsWith(t)
    : t.endsWith("/*") ? type.startsWith(t.slice(0, -1))
    : type === t,
  );
}

function handle(list: FileList | null | undefined) {
  if (!list || props.disabled || props.busy) return;
  const files = Array.from(list).filter(acceptFile);
  const rejected = list.length - files.length;
  if (files.length) emit("files", props.multiple ? files : files.slice(0, 1));
  if (rejected > 0 && files.length === 0) {
    // Nothing usable — nudge via the hint line; parent toasts handle deeper validation.
    shake.value = true;
    setTimeout(() => (shake.value = false), 400);
  }
}
const shake = ref(false);

function onDrop(e: DragEvent) {
  dragging.value = 0;
  handle(e.dataTransfer?.files);
}
function onChange(e: Event) {
  const input = e.target as HTMLInputElement;
  handle(input.files);
  input.value = "";
}
function browse() {
  if (!props.disabled && !props.busy) inputRef.value?.click();
}
</script>

<template>
  <!-- Drag events augment the keyboard-accessible browse button; the container is not a control. -->
  <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -->
  <div
    class="rounded-surface border-2 border-dashed text-center transition-colors focus-within:ring-2 focus-within:ring-focus-ring"
    :class="[
      dragging > 0
        ? 'border-brand-400 bg-brand-50/50'
        : 'border-edge-control bg-surface hover:border-ink-subtle',
      disabled || busy ? 'pointer-events-none opacity-60' : 'cursor-pointer',
      shake ? 'border-danger-400' : '',
    ]"
    :aria-disabled="disabled || busy"
    @dragenter.prevent="dragging++"
    @dragover.prevent
    @dragleave.prevent="dragging = Math.max(0, dragging - 1)"
    @drop.prevent="onDrop"
  >
    <!-- ⚠ No `outline-none` beside the focus outline: in Tailwind 4 it sets the outline STYLE to none, which the
         `focus-visible:outline-2` that follows inherits, so a keyboard user tabbing here saw no ring at all
         (Applicants audit, 2026-12-01). -->
    <button
      type="button"
      :class="compact ? 'h-full p-3 text-left' : 'px-6 py-12'"
      :aria-label="buttonLabel"
      class="w-full rounded-surface focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-focus-ring"
      :disabled="disabled || busy"
      @click="browse"
    >
      <slot v-if="compact" />
      <template v-else>
        <AppIcon :icon="ArrowUpTrayIcon" class="mx-auto size-10 text-brand-accent-strong transition-colors" aria-hidden="true" />
        <span class="mt-4 block text-sm font-medium text-ink">
          {{ busy ? busyLabel : label }}
        </span>
        <span class="mt-1 block text-sm text-ink-tertiary">
          or <span class="font-semibold text-link">browse files</span>
        </span>
        <span v-if="hint" class="mt-2 block text-xs text-ink-tertiary">{{ hint }}</span>
      </template>
    </button>
    <input
      ref="inputRef"
      type="file"
      class="sr-only"
      :accept="accept"
      :multiple="multiple"
      :disabled="disabled || busy"
      tabindex="-1"
      @change="onChange"
    />
  </div>
</template>
