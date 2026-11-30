import { computed, onBeforeUnmount, reactive, type Ref } from "vue";
import { useResizeObserver } from "@vueuse/core";

/**
 * Chrome fixed along the bottom of the window — a phone's action bar, a section's tab row — and how
 * tall it is now.
 *
 * ── WHY ────────────────────────────────────────────────────────────────────────────────────────
 * A bar is the page's; the page's bottom padding is the shell's; neither can see the other. So a bar
 * says how tall it is HERE, measured, and the shell ends the page above the tallest (`style.css`,
 * `.shell-main-padding`). It began with the Ask AI launcher, which parked in the bottom-right corner
 * over the shelf walk's "Record count" at 390 px (UI-standardization browser pass, 2026-10-15); the
 * launcher is gone since the assistant became a column beside the page (F21 D-AI10, 2026-11-30).
 * The height is read from the element, never restated: the bar's padding includes the
 * safe-area inset, which no constant could know.
 *
 * ── TWO LAYERS (DESIGN-SYSTEM-CONTRACT.md §9, Maintenance M4) ─────────────────────────────────
 * The shop's tab row (`SectionTabBar`) sits on the window's edge and a page's verbs (`WalkActions`)
 * stand on top of it: verbs are what this page does, doors are where else to go, and the thumb
 * reaches the verbs first. So a registration is a BASE (the tab row, on the edge) or a bar (above
 * every base), the bar reads `bottomBaseHeight` for where to stand, and the page's bottom padding
 * reads the sum. A bar hidden by a breakpoint (`md:hidden`) measures 0, so everything
 * returns to the edge on a wider window with nothing to unregister.
 */
const bars = reactive(new Map<symbol, number>());
const bases = reactive(new Map<symbol, number>());

/** The tallest chrome on the window's edge now — the tab row — in px; 0 when there is none. */
export const bottomBaseHeight = computed(() => Math.max(0, ...bases.values()));

/** Everything fixed along the bottom now — the base plus the tallest bar on it — in px. */
export const bottomChromeHeight = computed(() => bottomBaseHeight.value + Math.max(0, ...bars.values()));

/** Register `el` as bottom chrome for the life of the calling component; `base` for the edge layer. */
export function useBottomChrome(el: Ref<HTMLElement | null>, { base = false }: { base?: boolean } = {}) {
  const id = Symbol("bottom-chrome");
  const layer = base ? bases : bars;
  useResizeObserver(el, () => layer.set(id, el.value?.offsetHeight ?? 0));
  onBeforeUnmount(() => layer.delete(id));
}
