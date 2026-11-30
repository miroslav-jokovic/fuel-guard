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
 *  · `left` / `right` — how far from each window edge the shell's top bar must keep its controls.
 *  · `top` — how far the shell's top bar and the sidebar's top row move DOWN. Zero on Windows: the
 *    buttons sit at the right end of the band, the top bar's own padding clears them, and the 32–40 px
 *    the operating system's bar used to take is the page's. On macOS it is the band's height: the
 *    traffic lights sit over the sidebar's wordmark and collapse control, which a 60 px collapsed
 *    sidebar cannot pad sideways around, and the sidebar's top row and the top bar are one rule across
 *    the app (`AppSidebar`'s comment: move both or neither). So on a Mac the gain is the native window,
 *    not the height.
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
  return { left, right, height, top: left > 0 ? height : 0 };
}

/**
 * The top bar's horizontal padding in the overlay mode, in px. `start` is where the bar's own box
 * begins (the sidebar's width at `lg` and up, else 0); `basePad` is the padding it has anyway
 * (`px-4` / `sm:px-6` / `lg:px-8`). A window button that is already behind the sidebar asks nothing.
 *
 * On the RIGHT (Windows' caption buttons, which share the bar's row) a control keeps the bar's whole
 * gutter (`basePad`) from a window button, the same distance it keeps from the window's edge without
 * one. The first cut kept 8 px, and in Edge installed on Windows (2026-11-30, the owner's screenshot)
 * the bell sat 8 px from the "…" button and hung 20 px below the 33 px caption strip, so the two read
 * as one overlapping cluster — the Windows hand check D-WD35 left open. On the LEFT (a Mac's traffic
 * lights) the bar has already stepped down below them (`top`), so 8 px stays there.
 */
export function titlebarPadding(insets: TitlebarInsets, start: number, basePad: number): { left: number; right: number } {
  return {
    left: insets.left > start ? Math.max(basePad, insets.left - start + 8) : basePad,
    right: insets.right > 0 ? insets.right + basePad : basePad,
  };
}
