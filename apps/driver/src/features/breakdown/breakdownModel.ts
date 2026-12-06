import type { BreakdownStatus, DriverBreakdownUnit, DriverBreakdownUnitsResponse } from '@silvicom/shared';

/**
 * "Report a breakdown" (S8a, DF-11): what the screen offers and says. Pure, so the words are tested once.
 * A unit with an open case says so — the driver is adding to what the office already has, not starting over.
 */
const STATUS_WORDS: Record<BreakdownStatus, string> = {
  open: 'Reported — the office is working on it',
  shop_chosen: 'Reported — a shop has been chosen',
  driver_sent: 'Reported — you were sent to a shop',
  in_repair: 'Reported — in repair',
  closed: 'Closed',
};

export interface UnitChoice {
  kind: 'truck' | 'trailer';
  label: string;
  /** Null = no open case on it. */
  caseLine: string | null;
}

export function unitChoices(units: DriverBreakdownUnitsResponse | undefined): UnitChoice[] {
  const one = (kind: 'truck' | 'trailer', u: DriverBreakdownUnit | null): UnitChoice | null =>
    u
      ? {
          kind,
          label: `${kind === 'truck' ? 'Truck' : 'Trailer'}${u.unitNumber ? ` ${u.unitNumber}` : ''}`,
          caseLine: u.openStatus ? STATUS_WORDS[u.openStatus] : null,
        }
      : null;
  return [one('truck', units?.truck ?? null), one('trailer', units?.trailer ?? null)].filter((c): c is UnitChoice => c !== null);
}

export type CanMove = 'yes' | 'no' | 'unsure';
export const canMoveValue = (v: CanMove): boolean | null => (v === 'yes' ? true : v === 'no' ? false : null);
