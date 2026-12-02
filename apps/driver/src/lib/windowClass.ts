/**
 * Window size classes (enterprise plan S4.1, D-DA11): Android's own breakpoints, read from the WINDOW,
 * never from "is this a tablet". A phone in split screen is compact; the fleet's Galaxy Tab A9 is
 * medium in portrait (601 dp) and expanded in landscape (1007 dp), measured by adb on 2026-11-27
 * (`enterprise-progress/2026-11-27-1520-s0-tablet.md`). Android 16 ignores the app's portrait lock on a
 * display that wide, so both orientations are real and both are rules here, not device checks.
 *
 * Breakpoints: https://developer.android.com/develop/ui/compose/layouts/adaptive/use-window-size-classes
 * (compact < 600 dp ≤ medium < 840 dp ≤ expanded). React Native's `useWindowDimensions` is in dp.
 */
export type WindowClass = 'compact' | 'medium' | 'expanded';

export const MEDIUM_MIN_DP = 600;
export const EXPANDED_MIN_DP = 840;

export function windowClass(width: number): WindowClass {
  if (width >= EXPANDED_MIN_DP) return 'expanded';
  if (width >= MEDIUM_MIN_DP) return 'medium';
  return 'compact';
}

/**
 * The readable column a single-pane screen is held to. Compact uses the whole width. Medium keeps the
 * 560 dp column the app has used since P1 — at 601 dp that is nearly the whole window. Expanded gets a
 * wider 640 dp column rather than a 1007 dp line length, which no text should be set at.
 */
export function columnMaxWidth(width: number): number | null {
  const cls = windowClass(width);
  if (cls === 'compact') return null;
  return cls === 'medium' ? 560 : 640;
}

/**
 * Whether a list screen shows its list and the selected item side by side (S4.2). Only at expanded.
 * Material 3's list–detail layout shows ONE pane at medium; at 601 dp two panes are ~300 dp each, too
 * narrow for a stop name or a message without wrapping every line (S4.2 named medium too; this is the
 * platform guidance it cites). The list pane is LIST_PANE_DP wide and the detail takes the rest.
 */
export function showsTwoPanes(width: number): boolean {
  return windowClass(width) === 'expanded';
}

export const LIST_PANE_DP = 360;
