<script setup lang="ts">
/**
 * The drag edge on a docked side column's left (`sideColumns.ts`), as Samsara's panel has: drag it, or
 * focus it and press ← / → (Shift for bigger steps). A focusable `role="separator"` with a value is the
 * ARIA window-splitter widget (WAI-ARIA APG). `resizing` is told to the column so its width stops
 * animating under the pointer — a transition chasing a drag reads as lag.
 *
 * A key press emits a STEP, not a width: the column adds it to its width as it stands, so presses faster
 * than a render (a held key) each count — a width computed from this prop would repeat a stale one.
 */
const props = defineProps<{ width: number; min: number; max: number; label: string }>();
const emit = defineEmits<{ resize: [px: number]; step: [px: number]; resizing: [on: boolean] }>();

function start(e: PointerEvent) {
  const handle = e.currentTarget as HTMLElement;
  handle.setPointerCapture(e.pointerId);
  emit("resizing", true);
  const startX = e.clientX;
  const startWidth = props.width;
  const move = (ev: PointerEvent) => emit("resize", startWidth + (startX - ev.clientX));
  const end = () => {
    emit("resizing", false);
    handle.removeEventListener("pointermove", move);
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end, { once: true });
  handle.addEventListener("pointercancel", end, { once: true });
}
function byKey(e: KeyboardEvent) {
  const step = e.shiftKey ? 64 : 16;
  if (e.key === "ArrowLeft") emit("step", step);
  else if (e.key === "ArrowRight") emit("step", -step);
  else return;
  e.preventDefault();
}
</script>

<template>
  <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -->
  <div
    role="separator"
    aria-orientation="vertical"
    :aria-label="label"
    :aria-valuenow="width"
    :aria-valuemin="min"
    :aria-valuemax="max"
    tabindex="0"
    class="absolute inset-y-0 -left-1 z-raised w-2 cursor-col-resize touch-none transition-colors hover:bg-brand-100 focus-visible:bg-brand-100 focus-visible:outline-none"
    @pointerdown="start"
    @keydown="byKey"
  />
</template>
