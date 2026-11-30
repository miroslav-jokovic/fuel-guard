import { useStoredColumnWidth, clampWidth, type ColumnWidthSpec } from "@/components/sideColumn/sideColumns";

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
export const COLUMN_DEFAULT = 416;
export const COLUMN_MIN = 320;
export const COLUMN_MAX = 640;
const SPEC: ColumnWidthSpec = { storageKey: "fg.assistant-column-width", initial: COLUMN_DEFAULT, min: COLUMN_MIN, max: COLUMN_MAX };

export const clampColumnWidth = (px: number) => clampWidth(SPEC, px);
/** The stored width and its clamp are the side-column kit's (`sideColumns.ts`); this is Ask AI's spec. */
export const useColumnWidth = () => useStoredColumnWidth(SPEC);
