import { computed, ref } from "vue";

/**
 * The text-size preference (TEXT-SIZE-PLAN.md D-TS1–D-TS4).
 *
 * ── Why the root font size, and not the type scale ──────────────────────────────────────────────
 * Every office user who looked at Silvicom 360 in November 2026 said the same thing: everything is
 * too small. Measured on main that day, 1,110 class uses were `text-sm` (14 px — the body default)
 * and 798 were `text-xs` (12 px), so half the product's text was 12 px or less, usually in grey ink.
 * They asked for it "zoomed in", and the app is built in rem almost without exception (three
 * arbitrary px sizes in the whole of apps/web), so one property on `<html>` does exactly what
 * browser zoom does: text, padding, buttons, icons, row heights and the sidebar grow together.
 * Re-stepping the scale per class would have touched ~2,000 call sites and made the words larger
 * inside controls that stayed the same size — the complaint was "texts AND items".
 *
 * The sizes are percentages, not pixels, so a person who already raised their browser's default
 * font size keeps that on top of this — the old fixed default ignored it.
 *
 * ── Where the numbers live ──────────────────────────────────────────────────────────────────────
 * The CSS (`style.css`, `html[data-text-size]`) owns the font sizes, including the 112.5 % desk
 * default that paints before any script runs. This file owns the choice and the same three factors for the
 * things CSS cannot reach — Chart.js draws on a canvas in px (`chartTheme.ts`, `BaseChart.vue`).
 * `useTextSize.test.ts` reads both and fails when they disagree.
 *
 * ── Per device, like the colour scheme ──────────────────────────────────────────────────────────
 * Stored in localStorage for the reason `useColorScheme` gives: the same person wants a different
 * size on a 13-inch laptop than on the 27-inch screen at the desk, and a choice made on one should
 * not shrink the other.
 */
export type TextSize = "compact" | "standard" | "large";

export const TEXT_SIZES: readonly TextSize[] = ["compact", "standard", "large"];

/** The factor against the browser's own default (16 px unless the person changed it). */
export const TEXT_SCALE: Readonly<Record<TextSize, number>> = {
  compact: 1,
  standard: 1.125,
  large: 1.25,
};

/** D-TS2: the default is the larger size; "Compact" is the November 2026 look, kept one click away. */
export const DEFAULT_TEXT_SIZE: TextSize = "standard";

const STORAGE_KEY = "fg.text-size";

function read(): TextSize {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return TEXT_SIZES.includes(stored as TextSize) ? (stored as TextSize) : DEFAULT_TEXT_SIZE;
  } catch {
    // Safari in private mode throws on localStorage access rather than returning null.
    return DEFAULT_TEXT_SIZE;
  }
}

/** Module-level so every caller shares one value — the preference is global, not per-component. */
const size = ref<TextSize>(read());

/**
 * Standard is only larger at a desk (D-TS5): below 64rem the CSS keeps it at 100 %, so the canvas
 * must too. The same media query as `style.css`, kept current like `useColorScheme`'s system query.
 */
export const DESK_QUERY = "(min-width: 64rem)";
const deskQuery = typeof window !== "undefined" ? window.matchMedia?.(DESK_QUERY) : undefined;
const atDesk = ref(deskQuery?.matches ?? true);
deskQuery?.addEventListener?.("change", (e) => {
  atDesk.value = e.matches;
});

/**
 * The factor the page is actually drawn at, reactive. A chart config built inside a `computed` that
 * reads this is rebuilt when the person changes the size, so its labels follow the rest of the page
 * without a reload.
 */
export const textScale = computed(() => (size.value === "standard" && !atDesk.value ? 1 : TEXT_SCALE[size.value]));

function paint(value: TextSize) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.textSize = value;
}

/** Applied before mount, beside `initColorScheme`, so a stored choice is the first paint. */
export function initTextSize() {
  paint(size.value);
}

export function useTextSize() {
  function set(value: TextSize) {
    size.value = value;
    paint(value);
    try {
      if (value === DEFAULT_TEXT_SIZE) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // A preference that cannot be stored still applies for this session.
    }
  }

  return { size: computed(() => size.value), scale: textScale, set };
}
