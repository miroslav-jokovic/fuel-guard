/**
 * How urgent a row is, coloured over the WHOLE row (DESIGN-SYSTEM-CONTRACT.md §4.2, "Urgency row tint").
 *
 * Asked for from the office on 2026-12-01 about Follow-ups › Idling: a badge per row made every row look
 * the same at a glance, and the eye had to read each one to find the truck idling now. A tinted row is
 * found before anything is read. Two levels, no more: a third tint is a colour the reader has to learn.
 *
 * One map for the table's row and the narrow screen's card, so a phone and a desk show the same colour;
 * a page passes the level, never a class string, so no page invents its own red. Colour is never the
 * only cue (WCAG 1.4.1): a page that tints a row also says why in the row's own words.
 */
export type RowTone = "danger" | "warning";

/** A table row: the tint, and a hover one step darker so the row still answers the pointer. */
export const ROW_TONE_ROW: Record<RowTone, string> = {
  danger: "bg-danger-50 hover:bg-danger-100",
  warning: "bg-warning-50 hover:bg-warning-100",
};

/** A card: the tint in place of the surface, and its edge in the same hue. */
export const ROW_TONE_CARD: Record<RowTone, string> = {
  danger: "bg-danger-50 shadow-card ring-1 ring-danger-200",
  warning: "bg-warning-50 shadow-card ring-1 ring-warning-200",
};
