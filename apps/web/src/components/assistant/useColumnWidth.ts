import { ref } from "vue";

/**
 * How wide the Ask AI column is (F21 D-AI10), and the one place that clamps it.
 *
 * 26rem by default — the width the floating dock had, which the thread's tables and the composer
 * were laid out for. 320 px is the narrowest a three-column answer table still reads in; 640 px is
 * where a 1280 px window with the sidebar open keeps about 370 px of page, below which the page is
 * no longer the thing being looked at.
 *
 * localStorage, for the reason `useColorScheme` gives: how wide a person likes the column is a
 * preference of this person on this screen, not organisation data, and must survive a reload.
 */
const STORAGE_KEY = "fg.assistant-column-width";
export const COLUMN_DEFAULT = 416;
export const COLUMN_MIN = 320;
export const COLUMN_MAX = 640;

export const clampColumnWidth = (px: number) => Math.round(Math.min(COLUMN_MAX, Math.max(COLUMN_MIN, px)));

function read(): number {
  try {
    const stored = Number(localStorage.getItem(STORAGE_KEY));
    if (Number.isFinite(stored) && stored > 0) return clampColumnWidth(stored);
  } catch {
    // Unreadable (Safari private mode throws): the default is the honest answer.
  }
  return COLUMN_DEFAULT;
}

export function useColumnWidth() {
  const width = ref(read());
  function set(px: number) {
    width.value = clampColumnWidth(px);
    try {
      localStorage.setItem(STORAGE_KEY, String(width.value));
    } catch {
      // A width that cannot be stored still holds for this session.
    }
  }
  return { width, set };
}

/**
 * How much room the column takes at the window's right edge now, in px: its width while it is docked
 * open, else 0. Written by `AssistantColumn`, read by `AppShell` as the content's right padding — the
 * same arrangement as the fixed sidebar and the content's left padding, and `bottomChrome.ts`'s for a
 * bar the shell cannot see.
 *
 * Padding rather than a flex row of page + column (the first build): with padding every page's own
 * DOM and layout are exactly what they were before the column existed, which a flex row around
 * `<main>` cannot promise for full-bleed pages and their `h-full` chain.
 */
export const assistantColumnInset = ref(0);
