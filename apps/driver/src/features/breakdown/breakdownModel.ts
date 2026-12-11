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

/**
 * D-RW83: the words that teach texting BREAKDOWN, and the link that opens the phone's messages with it typed. The
 * server only reads a text whose FIRST word is BREAKDOWN, so the link fills in exactly that word. iOS separates the
 * body with `&`, Android with `?` (each platform's own `sms:` URL rule).
 */
export const BREAKDOWN_TEXT_WORD = 'BREAKDOWN';

export function breakdownTextLine(numberWords: string): string {
  return `No signal for the app? Text ${BREAKDOWN_TEXT_WORD} to ${numberWords} from your phone. The office gets it on your truck.`;
}

export function breakdownTextUrl(e164: string, os: string): string {
  return `sms:${e164}${os === 'ios' ? '&' : '?'}body=${BREAKDOWN_TEXT_WORD}`;
}
