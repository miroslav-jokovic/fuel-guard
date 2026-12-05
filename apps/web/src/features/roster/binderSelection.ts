import { DQ_EXPORT_MAX_DRIVERS } from "@silvicom/shared";

/**
 * What one audit binder — and one stack of scan cover sheets — can carry from the Drivers list's selection
 * (DQ-INTO-DRIVERS-PLAN DD2, D-DQ19; `DQ_EXPORT_MAX_DRIVERS`, which both APIs enforce).
 *
 * The selection itself is no longer held to it (ORC-CN1c, 12-05): the same ticks now also choose who gets the consent
 * form, which reaches the whole filtered roster at once ("select all N matching"). So the limit moved from the ticking
 * to the two actions it belongs to: past it, they are off and the bar says why, instead of a tick silently not taking.
 */
export const overBinderLimit = (selected: ReadonlySet<string>): boolean => selected.size > DQ_EXPORT_MAX_DRIVERS;
