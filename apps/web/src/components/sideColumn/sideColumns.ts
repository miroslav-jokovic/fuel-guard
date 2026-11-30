import { computed, onBeforeUnmount, reactive, ref, watchEffect } from "vue";

/**
 * Columns docked at the window's right edge — Ask AI's (F21 D-AI10) and a queue page's open row
 * (WARNING-DESK-V2-PLAN D-WD31, amended 2026-11-30) — and the three facts they share. The owner asked
 * for Follow-ups' right side to be "the same solution as Ask AI, the way Samsara solves this column"
 * (2026-11-30), so the mechanism Ask AI's column was built with moved here instead of being copied:
 * a second copy of a breakpoint, a width store or an inset is a workaround with a delay fuse.
 *
 * ── WHEN A COLUMN DOCKS ──────────────────────────────────────────────────────────────────────────
 * From a 1280 px window (`xl`). Below it there is no room for a page and a column side by side, and
 * each column's owner falls back to its own sheet or drawer over the page.
 *
 * ── HOW THE PAGE MAKES ROOM ──────────────────────────────────────────────────────────────────────
 * Each docked open column registers its width; `AppShell` pads the content by the sum, the way it pads
 * the left for the fixed sidebar. Padding rather than a flex row of page + columns: every page keeps
 * exactly the DOM and layout it had without a column, which a flex row around `<main>` cannot promise
 * for full-bleed pages and their `h-full` chain (D-AI10's first build).
 *
 * ── WHICH COLUMN IS OUTERMOST ────────────────────────────────────────────────────────────────────
 * `order` 0 sits at the window's edge, higher orders step inwards by the widths outside them. Ask AI is
 * 0: it follows the person across pages, so it keeps one place; a page's column opens beside it.
 */
export const SIDE_COLUMN_DOCKED = "(min-width: 1280px)";

export type ColumnWidthSpec = {
  /** localStorage key: how wide a person likes a column is a preference of this screen, not org data. */
  storageKey: string;
  initial: number;
  min: number;
  max: number;
};

export const clampWidth = (spec: Pick<ColumnWidthSpec, "min" | "max">, px: number) => Math.round(Math.min(spec.max, Math.max(spec.min, px)));

function read(spec: ColumnWidthSpec): number {
  try {
    const stored = Number(localStorage.getItem(spec.storageKey));
    if (Number.isFinite(stored) && stored > 0) return clampWidth(spec, stored);
  } catch {
    // Unreadable (Safari private mode throws): the default is the honest answer.
  }
  return spec.initial;
}

export function useStoredColumnWidth(spec: ColumnWidthSpec) {
  const width = ref(read(spec));
  function set(px: number) {
    width.value = clampWidth(spec, px);
    try {
      localStorage.setItem(spec.storageKey, String(width.value));
    } catch {
      // A width that cannot be stored still holds for this session.
    }
  }
  return { width, set };
}

/** id → the room a column takes now (0 when closed or not docked) and its place from the edge. */
const columns = reactive(new Map<string, { width: number; order: number }>());

/** The content's right padding, px: every docked open column's width. Read by `AppShell`. */
export const sideColumnsInset = computed(() => [...columns.values()].reduce((sum, c) => sum + c.width, 0));

/**
 * A column takes `room()` px at the right edge (its width while docked and open, else 0). Returns its
 * distance from the window's edge: the widths of the columns outside it.
 */
export function useSideColumnRoom(id: string, order: number, room: () => number) {
  watchEffect(() => columns.set(id, { width: room(), order }));
  onBeforeUnmount(() => columns.delete(id));
  return computed(() => [...columns.values()].filter((c) => c.order < order).reduce((sum, c) => sum + c.width, 0));
}
