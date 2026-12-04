import type { DriverHomeTimeResponse } from '@silvicom/shared';
import type { Tone } from '@/components/tone';

/**
 * What Today says about home time (DF-18, S8e), read side. The state is the office's own (`homeTimeState`, D-HT21) and
 * the words follow the office badge — "Home time from …", "Home until …", "Overdue since …" — said to the driver. The
 * last home time sits under it. No period at all = no row. Asking for home time waits on B-MK8 and is not offered here.
 */
export interface HomeTimeRow {
  title: string;
  subtitle: string | null;
  disc?: Tone;
}

export function homeTimeRow(res: DriverHomeTimeResponse | undefined, day: (iso: string) => string): HomeTimeRow | null {
  if (!res || (!res.current && !res.last)) return null;
  const last = res.last ? `Last home ${day(res.last.startAt)} – ${day(res.last.endAt)}` : null;
  const c = res.current;
  if (!c) return { title: 'No home time scheduled', subtitle: last };
  switch (c.state) {
    case 'scheduled':
      return { title: `Home time from ${day(c.startAt)}`, subtitle: [`back ${day(c.expectedReturnAt)}`, last].filter(Boolean).join(' · ') };
    case 'active':
      return { title: `Home until ${day(c.expectedReturnAt)}`, subtitle: last };
    case 'overdue':
      return { title: `Overdue since ${day(c.expectedReturnAt)}`, subtitle: 'Call dispatch with your return date', disc: 'danger' };
    // The API sends only a live period here; an ended or canceled one would be no current home time.
    case 'ended':
    case 'canceled':
      return { title: 'No home time scheduled', subtitle: last };
  }
}
