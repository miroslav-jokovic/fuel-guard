import { DRIVERS_EMAIL_TO_FIX } from "@silvicom/shared";
import type { FilterChip } from "@silvicom/ui";

/**
 * The Drivers list's "Email" filter (D-ORC116): the office's fix list before consent forms go out, as a
 * filter on the list rather than a page. Which drivers it keeps is `driverEmailProblem`'s answer
 * (`rosterRows.ts`); this file only names the control and its chip.
 *
 * In the toolbar's More popover, beside Home time: the inline row holds four controls (`lint:ui-adoption`).
 */
export const EMAIL_FILTER_OPTIONS = [
  { value: "", label: "Any email" },
  { value: DRIVERS_EMAIL_TO_FIX, label: "Missing or looks cut off" },
];

export const emailFilterChips = (value: string): FilterChip[] =>
  value === DRIVERS_EMAIL_TO_FIX ? [{ key: "email", label: "Email", value: "Missing or looks cut off" }] : [];
