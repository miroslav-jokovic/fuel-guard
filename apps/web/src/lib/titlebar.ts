/**
 * Where the installed window's own buttons are, when the app draws its title bar (WARNING-DESK-V2-PLAN
 * D-WD35, R10).
 *
 * With `display_override: ["window-controls-overlay"]` an installed Silvicom window on a PC or a Mac
 * loses the operating system's title bar: the page runs to the top of the window and the minimise /
 * maximise / close buttons float over it — on the RIGHT on Windows, the three traffic lights on the
 * LEFT on macOS. The browser reports the free part of that top band as one rectangle
 * (`navigator.windowControlsOverlay.getTitlebarAreaRect()`); everything outside it, in the band, is a
 * window button. This turns that rectangle into the three numbers the shell lays out with.
 *
 *  · `left` / `right` — how far from each window edge the window's buttons reach.
 *  · `top` — how far the shell's top bar and the sidebar's top row move DOWN: the band's height, on
 *    both systems. The band is then plain canvas across the window, and the buttons sit on it the way
 *    they sit on the operating system's own bar.
 *
 *    ⚠ Windows used to answer 0 here, keeping the band for the page (the first cut, 2026-11-29), and
 *    it cannot work. Windows paints minimise / maximise / close (and the browser's "…") ITSELF, on a
 *    solid block of the theme colour the whole band tall — never transparently over the page. With
 *    the bar sharing the band, the dashboard's photograph ran up behind that block, so the buttons
 *    stood in a pale box on the sky, and the bar's own controls (Ask 360, the bell) hung half into the
 *    band beside them: the owner's screenshots of 2026-11-30, twice ("really bad thing on header" —
 *    "on Mac it is ok"). A wider gap (PR 2793) and a feathered ground under the buttons (PR 2797) were
 *    both tried and both still showed the block's edge over a dark photograph. The Mac rule had been
 *    right all along, so it is now the rule: the bar steps down below the band, the page's photograph
 *    starts below it too (`--backdrop-lift` is the bar plus `<main>`'s padding, measured from the
 *    bar's top edge), and the block meets canvas it is the colour of. The 33 px is the price, the same
 *    price the operating system's title bar charged; what the overlay still buys is one native-looking
 *    window with a draggable bar instead of a browser-grey strip.
 *
  * Pure, so the rule is tested without a browser that has the API; `useWindowControlsOverlay` is the
 * listener. A window that is not in the overlay mode — every phone, Safari's "Add to Dock", a browser
 * tab, or a person who switched back to the classic title bar — answers `null`, and the shell is
 * exactly what it was.
 */
export interface TitlebarInsets {
  left: number;
  right: number;
  top: number;
  /** The band's height, for anything that must clear the window buttons wherever they are. */
  height: number;
}

export interface TitlebarRect {
  x: number;
  width: number;
  height: number;
}

export function titlebarInsets(visible: boolean, rect: TitlebarRect | null, viewportWidth: number): TitlebarInsets | null {
  if (!visible || !rect || rect.height <= 0 || viewportWidth <= 0) return null;
  const left = Math.max(0, Math.round(rect.x));
  const right = Math.max(0, Math.round(viewportWidth - (rect.x + rect.width)));
  const height = Math.round(rect.height);
  return { left, right, height, top: height };
}

/**
 * The top bar's horizontal padding in the overlay mode, in px. `start` is where the bar's own box
 * begins (the sidebar's width at `lg` and up, else 0); `basePad` is the padding it has anyway
 * (`px-4` / `sm:px-6` / `lg:px-8`). The bar sits below the band (`top`), so Windows' buttons on the
 * right ask nothing of it. A Mac's traffic lights on the left, with no sidebar beside the bar to sit
 * on, still get their 8 px — kept as it was because the Mac layout was the one that was right.
 */
export function titlebarPadding(insets: TitlebarInsets, start: number, basePad: number): { left: number; right: number } {
  return {
    left: insets.left > start ? Math.max(basePad, insets.left - start + 8) : basePad,
    right: basePad,
  };
}
