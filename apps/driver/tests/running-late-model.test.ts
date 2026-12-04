import { describe, expect, it } from 'vitest';
import { RUNNING_LATE_REASONS } from '@silvicom/shared';
import { canReportLate, lateReasonChoices, lateTimeChoices } from '../src/features/loads/runningLateModel';

describe('runningLateModel — the driver states the new time, the app computes none (DF-10, D-DA10)', () => {
  const now = Date.parse('2026-12-04T15:10:00Z');
  const clock = (iso: string) => iso.slice(11, 16);

  it('offers clock times from half an hour to a day, each saying how far ahead it is', () => {
    const c = lateTimeChoices(now, clock);
    expect(c[0]).toEqual({ value: '30', label: '15:40', subtitle: 'in 30 min' });
    expect(c.find((x) => x.value === '90')?.subtitle).toBe('in 1 h 30 min');
    expect(c.at(-1)).toEqual({ value: '1440', label: '15:10', subtitle: 'in 24 h' });
  });

  it('lists every reason the database accepts, and only those', () => {
    expect(lateReasonChoices().map((c) => c.value)).toEqual([...RUNNING_LATE_REASONS]);
  });

  it('is offered only at a stop not reached yet', () => {
    expect(['pending', 'arrived', 'completed', 'skipped'].filter((status) => canReportLate({ status }))).toEqual(['pending']);
  });
});
