import { legalDriveMs, type DriverHosResponse } from '@silvicom/shared';

/**
 * What Today says about hours of service (DF-12, S8b, D-DA8). Samsara's clocks, with their age — shown, never
 * computed beyond picking the smallest of drive, shift and cycle (`legalDriveMs`, the rule the fuel planner and the
 * board use), and never edited: the ELD of record is Samsara. A stale read says "as of" its time and stays grey;
 * a driver with no Samsara link is told why there is nothing, once, in plain words. Null = show no row.
 */
export interface HosRow {
  title: string;
  subtitle: string;
  stale: boolean;
}

export function hoursWords(ms: number | null): string {
  if (ms == null) return '—';
  const mins = Math.max(0, Math.floor(ms / 60_000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h === 0 ? `${m} min` : m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function hosRow(res: DriverHosResponse | undefined, clock: (iso: string) => string): HosRow | null {
  if (!res) return null;
  if (res.state === 'not_linked') return null;
  if (res.state === 'no_clock' || !res.hos) {
    return { title: 'Hours of service', subtitle: 'Samsara has not sent your clocks yet', stale: true };
  }
  const h = res.hos;
  const left = legalDriveMs({ ...h, timeUntilBreakMs: h.breakRemainingMs });
  const asOf = `as of ${clock(h.fetchedAt)}`;
  return {
    title: left == null ? 'Hours of service' : `${hoursWords(left)} of driving left`,
    subtitle: [
      `Drive ${hoursWords(h.driveRemainingMs)}`,
      `shift ${hoursWords(h.shiftRemainingMs)}`,
      `cycle ${hoursWords(h.cycleRemainingMs)}`,
      h.breakRemainingMs != null ? `break due in ${hoursWords(h.breakRemainingMs)}` : null,
      res.state === 'stale' ? `${asOf} — not current` : asOf,
    ].filter(Boolean).join(' · '),
    stale: res.state === 'stale',
  };
}
