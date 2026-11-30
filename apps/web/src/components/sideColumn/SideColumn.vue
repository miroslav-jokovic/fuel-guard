<script setup lang="ts">
import { computed, ref } from "vue";
import { useEventListener } from "@vueuse/core";
import ColumnResizeHandle from "./ColumnResizeHandle.vue";
import { useSideColumnRoom, useStoredColumnWidth, type ColumnWidthSpec } from "./sideColumns";

/**
 * A page's column docked at the window's right edge, full height, pushing the page — Ask AI's column
 * (F21 D-AI10) for a page's own detail, which the owner asked for on Follow-ups (2026-11-30, "the same
 * way Samsara solves this column"). Mount it only while docked (`SIDE_COLUMN_DOCKED`); below that the
 * page opens its drawer instead.
 *
 * Not a dialog: no scrim, nothing trapped, the page stays usable beside it. Closed it is 0 px wide,
 * `invisible` once the slide ends and `inert`, so neither pointer nor Tab reaches it. Escape closes it
 * only with focus INSIDE it — a drawer or modal the page opens owns Escape page-wide.
 *
 * `order` places it among the docked columns (`sideColumns.ts`): Ask AI is 0 at the edge, a page's
 * column is 1, beside it.
 */
const props = withDefaults(
  defineProps<{ open: boolean; id: string; label: string; spec: ColumnWidthSpec; order?: number }>(),
  { order: 1 },
);
const emit = defineEmits<{ close: [] }>();

const { width, set } = useStoredColumnWidth(props.spec);
const right = useSideColumnRoom(props.id, props.order, () => (props.open ? width.value : 0));
const resizing = ref(false);

const panel = ref<HTMLElement | null>(null);
useEventListener(panel, "keydown", (e: KeyboardEvent) => {
  if (e.key === "Escape" && props.open) {
    e.stopPropagation();
    emit("close");
  }
});

/**
 * `--wco-top` starts the column below the band an installed window's own buttons sit in (D-WD35,
 * `lib/titlebar.ts`): on Windows those buttons are painted on a solid block at the window's top RIGHT,
 * exactly where this column's header and close button would otherwise be. 0 in every other window.
 */
const style = computed(() => ({ width: props.open ? `${width.value}px` : "0px", right: `${right.value}px`, top: "var(--wco-top, 0px)" }));
</script>

<template>
  <aside
    ref="panel"
    :aria-label="label"
    :inert="open ? undefined : true"
    :style="style"
    class="fixed bottom-0 z-chrome overflow-hidden border-edge-subtle bg-surface motion-reduce:transition-none"
    :class="[
      open && 'border-l',
      !resizing && 'duration-300 ease-out',
      // Visibility transitions on the way OUT only, so the column stays painted while it slides away
      // and is visible at once on the way in (AssistantColumn measured why, 2026-11-30).
      !resizing && (open ? 'transition-[width,right]' : 'transition-[width,right,visibility]'),
      !open && 'invisible',
    ]"
    :data-side-column="id"
  >
    <div class="relative flex h-full flex-col" :style="{ width: `${width}px` }">
      <ColumnResizeHandle :width="width" :min="spec.min" :max="spec.max" :label="`Resize ${label}`" @resize="set" @step="set(width + $event)" @resizing="resizing = $event" />
      <div class="min-h-0 flex-1 overflow-y-auto">
        <slot />
      </div>
    </div>
  </aside>
</template>
