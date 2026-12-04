import { describe, expect, it } from 'vitest';
import { homeTimeRow } from '../src/features/homeTime/homeTimeModel';

const day = (iso: string) => iso.slice(5, 10);
const last = { startAt: '2026-11-20T12:00:00Z', endAt: '2026-11-24T18:00:00Z' };
const cur = (state: 'scheduled' | 'active' | 'overdue') => ({ state, startAt: '2026-12-06T12:00:00Z', expectedReturnAt: '2026-12-10T12:00:00Z' });

describe('homeTimeRow — the office badge, said to the driver (DF-18, D-HT21)', () => {
  it('scheduled: from when, back when, and the last home time', () => {
    expect(homeTimeRow({ current: cur('scheduled'), last }, day)).toEqual({ title: 'Home time from 12-06', subtitle: 'back 12-10 · Last home 11-20 – 11-24' });
  });
  it('home now, and overdue in red with what to do', () => {
    expect(homeTimeRow({ current: cur('active'), last: null }, day)).toEqual({ title: 'Home until 12-10', subtitle: null });
    expect(homeTimeRow({ current: cur('overdue'), last }, day)).toEqual({ title: 'Overdue since 12-10', subtitle: 'Call dispatch with your return date', disc: 'danger' });
  });
  it('only the last home time when nothing is scheduled; no row when there is none at all', () => {
    expect(homeTimeRow({ current: null, last }, day)).toEqual({ title: 'No home time scheduled', subtitle: 'Last home 11-20 – 11-24' });
    expect(homeTimeRow({ current: null, last: null }, day)).toBeNull();
    expect(homeTimeRow(undefined, day)).toBeNull();
  });
});
