<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";

/**
 * A queue page's list and the row it has open (WARNING-DESK-V2-PLAN D-WD31): one pane or two,
 * decided by the width the LAYOUT gets, never the window's.
 *
 * ── WHY THE CONTENT WIDTH ────────────────────────────────────────────────────────────────────────
 * The sidebar takes 272 px (60 collapsed), so a 1024 px window gives a page about 750 px — a medium
 * screen, whatever the window says. Material's list-detail canon (R1: compact/medium one pane,
 * expanded two) is about the space a layout actually has, so the root measures itself
 * (`ResizeObserver`) and switches at `twoPaneAt` (840 px, R1's expanded class).
 *
 * ── WHAT EACH MODE DOES ──────────────────────────────────────────────────────────────────────────
 * - **Two panes** (≥ `twoPaneAt`): the detail half the width between 416 and 672 px, the list the rest
 *   (see `split` below), side by side and NON-modal — the list stays
 *   readable and clickable, nothing traps focus. With nothing open the detail pane shows `#empty`.
 * - **One pane**: the list alone. The open row is the PAGE's drawer (`SlideOver`, the whole screen on a
 *   phone — D-WD32), told by `v-model:two-pane`. Why not draw the detail in the list's place here: a
 *   drawer already is the one-pane detail the plan describes — full screen on a phone, Back closes it,
 *   its footer pinned, the safe areas cleared, focus kept inside — and the list under it keeps its
 *   scroll and its page untouched. A second inline mode would be a second copy of all of that.
 *
 * ── THE SELECTION IS THE CALLER'S, IN THE URL ────────────────────────────────────────────────────
 * `v-model:selected` is a row key or null; the page binds it to its route query (`?open=`), so a link
 * opens the row, a reload keeps it and the system Back closes it — the same contract as every drawer
 * (contract §6). This component never touches the router.
 *
 * ── KEYBOARD (two panes) ─────────────────────────────────────────────────────────────────────────
 * `j`/`k` and ↓/↑ move the open row through `keys` (the list's order as drawn), `Esc` closes it. Ignored
 * while typing (an input, a select, a textarea, an editable element), with a modifier held (⌘K is the
 * palette's), and while a dialog is open over the page — its own keys are its own. In one pane the
 * drawer is a dialog and owns its keys; the arrows scroll the page.
 *
 * The selected row's highlight is the list's own (it is the caller's table); this draws panes only.
 */
const props = withDefaults(
  defineProps<{
    /** The open row's key, or null. Bind it to the URL. */
    selected: string | null;
    /** Row keys in the order the list draws them — what j/k and the arrows walk. */
    keys: readonly string[];
    /** The layout's own width at which it becomes two panes (R1's expanded class). */
    twoPaneAt?: number;
    /** Names the two regions for a screen reader. */
    listLabel?: string;
    detailLabel?: string;
  }>(),
  { twoPaneAt: 840, listLabel: "List", detailLabel: "Details" },
);
const emit = defineEmits<{ "update:selected": [key: string | null]; "update:twoPane": [twoPane: boolean] }>();

const root = ref<HTMLElement | null>(null);
const width = ref(0);
const twoPane = computed(() => width.value >= props.twoPaneAt);
/**
 * How the two panes share the width (D-WD31 amended 2026-11-30). The detail is half of it, held between
 * 26rem and 42rem; the list takes the rest. It was a fixed 40/60, and 60% of a wide monitor is a 1,270 px
 * pane for a call script and a two-field form, while the list beside it got 690 px and fell back to cards
 * — two columns of them (owner's screenshot, 2026-11-30: "on larger screens we should have tables"). The
 * detail's content is a column of text and one form: 672 px reads it whole (the 1440 px screenshot of
 * 2026-11-29 had it at ~600 px), and every pixel past that is the list's, where rows are compared.
 *
 * The list's width is also told to the `#list` slot, so the list chooses its form for the space it
 * really has: a table where its columns fit, cards where they would scroll sideways. `DataTable` by
 * itself reads the WINDOW, which in two panes is wrong both ways. Computed here, not observed, because
 * this component sets the columns: one number drives the grid and the slot. One pane: the whole width.
 */
const GAP = 24;
const DETAIL_MIN = 416;
const DETAIL_MAX = 672;
const split = computed(() => {
  if (!twoPane.value) return { list: width.value, detail: 0 };
  const detail = Math.round(Math.min(DETAIL_MAX, Math.max(DETAIL_MIN, (width.value - GAP) / 2)));
  return { list: Math.floor(width.value - GAP - detail), detail };
});
const listWidth = computed(() => split.value.list);
watch(twoPane, (v) => emit("update:twoPane", v));

function select(key: string | null): void {
  if (key !== props.selected) emit("update:selected", key);
}
const close = () => select(null);

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.closest !== "function") return false;
  return el.isContentEditable || el.closest("input, textarea, select, [contenteditable='true']") !== null;
}
function dialogOpen(): boolean {
  return document.querySelector("[role='dialog'][aria-modal='true'], dialog[open]") !== null;
}
function onKey(e: KeyboardEvent): void {
  if (!twoPane.value || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || dialogOpen()) return;
  if (e.key === "Escape") {
    if (props.selected === null) return;
    e.preventDefault();
    close();
    return;
  }
  const step = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
  if (step === 0 || props.keys.length === 0) return;
  e.preventDefault();
  const at = props.selected === null ? -1 : props.keys.indexOf(props.selected);
  const next = at === -1 ? (step === 1 ? 0 : props.keys.length - 1) : Math.min(props.keys.length - 1, Math.max(0, at + step));
  select(props.keys[next] ?? null);
}

/**
 * The detail pane's height: from where it stands to the window's foot, so its pinned footer (the line's
 * Save, D-WD33) is on screen without scrolling the page. A fixed `100dvh − header` was measured wrong
 * (2026-11-29, 1280×800): the pane starts under the page's title and tabs, ~300 px down, and sticky only
 * engages once the page scrolls — the footer sat 200 px below the fold. Recomputed on scroll and
 * resize; once stuck, the pane's top is the sticky offset and it takes the full height.
 */
const pane = ref<HTMLElement | null>(null);
const paneMax = ref<number | null>(null);
/** The fallback when the stylesheet's `top` cannot be read — the `5rem` below, at 16 px. */
const STICKY_TOP = 80;
function measurePane(): void {
  const el = pane.value;
  if (!el) return;
  // The sticky offset is read from the pane's own `top` rather than restated, because it moves: an
  // installed Mac window that draws its own title bar steps the shell's bar down (D-WD35, `--wco-top`).
  const stuckAt = Number.parseFloat(getComputedStyle(el).top);
  const top = Math.max(el.getBoundingClientRect().top, Number.isFinite(stuckAt) ? stuckAt : STICKY_TOP);
  paneMax.value = Math.max(320, Math.floor(window.innerHeight - top - 16));
}
watch([pane, twoPane], () => requestAnimationFrame(measurePane), { flush: "post" });

let observer: ResizeObserver | null = null;
onMounted(() => {
  document.addEventListener("keydown", onKey);
  window.addEventListener("scroll", measurePane, { passive: true, capture: true });
  window.addEventListener("resize", measurePane, { passive: true });
  const el = root.value;
  if (!el) return;
  width.value = el.getBoundingClientRect().width;
  emit("update:twoPane", twoPane.value);
  if (typeof ResizeObserver !== "undefined") {
    observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (typeof w === "number") width.value = w;
    });
    observer.observe(el);
  }
});
onBeforeUnmount(() => {
  document.removeEventListener("keydown", onKey);
  window.removeEventListener("scroll", measurePane, { capture: true });
  window.removeEventListener("resize", measurePane);
  observer?.disconnect();
});
</script>

<template>
  <div ref="root" class="min-w-0" :data-panes="twoPane ? 'two' : 'one'">
    <div v-if="twoPane" class="grid items-start gap-6" :style="{ gridTemplateColumns: `minmax(0, 1fr) ${split.detail}px` }">
      <section :aria-label="listLabel" class="min-w-0" data-pane="list">
        <slot name="list" :two-pane="true" :list-width="listWidth" :selected="selected" :select="select" />
      </section>
      <section
        ref="pane"
        :aria-label="detailLabel"
        :style="paneMax ? { maxHeight: `${paneMax}px` } : undefined"
        class="list-detail-pane min-w-0 overflow-y-auto rounded-surface border border-edge bg-surface"
        data-pane="detail"
      >
        <slot v-if="selected !== null" name="detail" :selected="selected" :close="close" />
        <slot v-else name="empty" />
      </section>
    </div>
    <section v-else :aria-label="listLabel" class="min-w-0" data-pane="list">
      <slot name="list" :two-pane="false" :list-width="listWidth" :selected="selected" :select="select" />
    </section>
  </div>
</template>

<style scoped>
/* Two panes: the detail stays in view while the list scrolls under it, and scrolls on its own. 5rem is
   the shell's sticky header (`AppShell`'s `h-16`) plus a gap. In an installed window that draws its own
   title bar the header keeps its 4rem — on Windows it shares the band with the window's buttons — and
   on a Mac it steps down below the traffic lights by `--wco-top` (D-WD35), which is 0 in every other
   window; `measurePane` reads this `top`. The max-height here is the fallback until the pane is measured. */
.list-detail-pane {
  position: sticky;
  top: calc(5rem + var(--wco-top, 0px));
  max-height: calc(100dvh - 6rem - var(--wco-top, 0px));
}
</style>
