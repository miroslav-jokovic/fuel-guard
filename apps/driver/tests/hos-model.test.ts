import { describe, expect, it } from 'vitest';
import { hosRow, hoursWords } from '../src/features/hos/hosModel';

const clock = (iso: string) => iso.slice(11, 16);
const hos = { status: 'driving', driveRemainingMs: 5 * 3_600_000 + 12 * 60_000, shiftRemainingMs: 7 * 3_600_000, cycleRemainingMs: 50 * 3_600_000, breakRemainingMs: 3 * 3_600_000, fetchedAt: '2026-12-04T14:10:00Z' };

describe('hosRow — Samsara says, the app shows (DF-12, D-DA8)', () => {
  it('leads with the smallest of drive, shift and cycle, then each clock and when Samsara said it', () => {
    expect(hosRow({ state: 'current', hos }, clock)).toEqual({
      title: '5 hr, 12 min of driving left',
      subtitle: 'Drive 5 hr, 12 min · shift 7 hr · cycle 50 hr · break due in 3 hr · as of 14:10',
      stale: false,
    });
  });
  it('says an old read is not current, and keeps it grey', () => {
    const r = hosRow({ state: 'stale', hos }, clock)!;
    expect([r.stale, r.subtitle.endsWith('as of 14:10 — not current')]).toEqual([true, true]);
  });
  it('shows nothing for a driver Samsara does not know, and says so when Samsara has sent nothing', () => {
    expect(hosRow({ state: 'not_linked', hos: null }, clock)).toBeNull();
    expect(hosRow({ state: 'no_clock', hos: null }, clock)?.subtitle).toBe('Samsara has not sent your clocks yet');
    expect(hosRow(undefined, clock)).toBeNull();
  });
  it('words a clock in the app\'s one wording, rounding down so it never shows more time than Samsara said', () => {
    expect([hoursWords(0), hoursWords(45 * 60_000), hoursWords(-5), hoursWords(null), hoursWords(59_999)]).toEqual(['0 min', '45 min', '0 min', '—', '0 min']);
  });
});
