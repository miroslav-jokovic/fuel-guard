/**
 * A row's colour over the WHOLE row (DESIGN-SYSTEM-CONTRACT.md §4.2, "Row tint") — in the BADGE's colours.
 *
 * Asked for from the office on 2026-12-01 about Follow-ups › Idling: a badge per row made every row look
 * the same at a glance, so the row itself carries the colour. And the owner's follow-up the same day:
 * the rows take the colours the badges have — each badge's `-50` fill and `-600/20` edge (`AppBadge`),
 * let through so the row's text stays the text of any other row. One tone vocabulary, so a red row and a red
 * badge on the next page are the same red, and a page passes a tone, never a class string.
 *
 * `neutral` is not a row tone: an untinted row already is the neutral one.
 *
 * Colour is never the only cue (WCAG 1.4.1): a page that tints a row also says why in the row's words.
 * Tailwind needs whole class names in the source, so each tone is written out rather than built.
 */
/** AppBadge's tones less `neutral` (DataTable.test.ts parses AppBadge to keep the two in step). */
export type RowTone = "danger" | "caution" | "warning" | "success" | "info" | "brand";

/** A table row: the badge's fill let through, and the full fill on hover so the row still answers the pointer. */
export const ROW_TONE_ROW: Record<RowTone, string> = {
  danger: "bg-danger-50/60 hover:bg-danger-50",
  caution: "bg-caution-50/60 hover:bg-caution-50",
  warning: "bg-warning-50/60 hover:bg-warning-50",
  success: "bg-success-50/60 hover:bg-success-50",
  info: "bg-info-50/60 hover:bg-info-50",
  brand: "bg-brand-50/60 hover:bg-brand-50",
};

/** A card: the same fill in place of the surface, edged with the badge's own faint ring. */
export const ROW_TONE_CARD: Record<RowTone, string> = {
  danger: "bg-danger-50/60 shadow-card ring-1 ring-danger-600/20",
  caution: "bg-caution-50/60 shadow-card ring-1 ring-caution-600/20",
  warning: "bg-warning-50/60 shadow-card ring-1 ring-warning-600/20",
  success: "bg-success-50/60 shadow-card ring-1 ring-success-600/20",
  info: "bg-info-50/60 shadow-card ring-1 ring-info-600/20",
  brand: "bg-brand-50/60 shadow-card ring-1 ring-brand-600/20",
};
