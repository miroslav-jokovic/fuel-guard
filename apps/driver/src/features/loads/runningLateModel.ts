import { RUNNING_LATE_REASONS, RUNNING_LATE_REASON_LABELS, type RunningLateReason } from '@silvicom/shared';

/**
 * "Running late" (DF-10, S8d): the driver says when they will be at the stop, and why. The app computes no
 * ETA (D-DA10) — each choice is a time the driver picks, shown as the clock time it lands on, so what dispatch
 * reads is the driver's own statement. The app has no time picker; steps from half an hour to a day cover a
 * driver's real answers, and 0711 refuses anything past a week anyway.
 */
export const LATE_STEPS_MINUTES = [30, 60, 90, 120, 180, 240, 360, 480, 720, 1440] as const;

export interface LateChoice<T extends string> {
  value: T;
  label: string;
  subtitle?: string;
}

/** "3:40 PM" with "in 30 min" under it; the value is the minutes, the eta is taken when the driver picks. */
export function lateTimeChoices(now: number, clock: (iso: string) => string): LateChoice<string>[] {
  return LATE_STEPS_MINUTES.map((m) => ({
    value: String(m),
    label: clock(new Date(now + m * 60_000).toISOString()),
    subtitle: `in ${m < 60 ? `${m} min` : m % 60 === 0 ? `${m / 60} h` : `${Math.floor(m / 60)} h ${m % 60} min`}`,
  }));
}

/** The reasons, in the order 0711 and the shared contract hold them. */
export function lateReasonChoices(): LateChoice<RunningLateReason>[] {
  return RUNNING_LATE_REASONS.map((r) => ({ value: r, label: RUNNING_LATE_REASON_LABELS[r] }));
}

/** A stop a driver can be late to: one they have not reached yet. Arrived, finished or skipped stops are past it. */
export const canReportLate = (stop: { status: string }): boolean => stop.status === 'pending';
