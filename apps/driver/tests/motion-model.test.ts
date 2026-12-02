import { describe, expect, it } from 'vitest';
import {
  ATTESTATION_TTL_MS,
  INITIAL_MOTION,
  lockCopy,
  motionReducer,
  speedMph,
  type MotionEvent,
  type MotionState,
} from '@/features/motion/motionModel';

// Enterprise plan S6.2 (D-DA5, D58): the driving lock, as a pure state machine.
const T = { lockAboveMph: 5, unlockAfterSeconds: 3 };
const MPH = 0.44704; // m/s per mph

function run(events: MotionEvent[], from: MotionState = INITIAL_MOTION): MotionState {
  return events.reduce((s, e) => motionReducer(s, e, T), from);
}
const fix = (mph: number | null, at: number): MotionEvent => ({ kind: 'fix', speedMps: mph === null ? null : mph * MPH, at });

describe('motionModel (S6.2)', () => {
  it('is locked before the first fix', () => {
    expect(INITIAL_MOTION.locked).toBe(true);
    expect(run([{ kind: 'tick', at: 10_000 }]).locked).toBe(true);
  });

  it('locks above 5 mph at once', () => {
    const s = run([fix(0, 0), { kind: 'tick', at: 4000 }, fix(6, 5000)]);
    expect(s).toMatchObject({ locked: true, reason: 'moving' });
  });

  it('does not lock at 5 mph or below once open', () => {
    expect(run([fix(0, 0), { kind: 'tick', at: 3000 }, fix(5, 4000)]).locked).toBe(false);
  });

  it('unlocks only after 3 s at a standstill', () => {
    const moving = run([fix(40, 0)]);
    expect(run([fix(0, 1000), { kind: 'tick', at: 3999 }], moving).locked).toBe(true);
    expect(run([fix(0, 1000), { kind: 'tick', at: 4000 }], moving)).toMatchObject({ locked: false, reason: 'stopped' });
  });

  it('restarts the 3 s when the truck creeps forward again', () => {
    const s = run([fix(40, 0), fix(0, 1000), fix(3, 2500), fix(0, 3000), { kind: 'tick', at: 4500 }]);
    expect(s.locked).toBe(true);
    expect(run([{ kind: 'tick', at: 6000 }], s).locked).toBe(false);
  });

  it('holds the last state when a fix carries no speed', () => {
    const moving = run([fix(40, 0)]);
    expect(run([fix(null, 60_000), { kind: 'tick', at: 120_000 }], moving).locked).toBe(true);
    const parked = run([fix(0, 0), { kind: 'tick', at: 5000 }]);
    expect(run([fix(null, 60_000)], parked).locked).toBe(false);
  });

  it('locks when permission is refused, and opens on I have parked', () => {
    const refused = run([{ kind: 'source', source: 'no_permission', at: 0 }]);
    expect(refused).toMatchObject({ locked: true, reason: 'unknown' });
    expect(run([{ kind: 'attest', at: 1000 }], refused)).toMatchObject({ locked: false, reason: 'attested' });
  });

  it('lets an attestation lapse after its time when there is no GPS', () => {
    const attested = run([{ kind: 'source', source: 'no_permission', at: 0 }, { kind: 'attest', at: 0 }]);
    expect(run([{ kind: 'tick', at: ATTESTATION_TTL_MS - 1 }], attested).locked).toBe(false);
    expect(run([{ kind: 'tick', at: ATTESTATION_TTL_MS }], attested).locked).toBe(true);
  });

  it('ends an attestation the moment the GPS says moving, and refuses one while moving', () => {
    const attested = run([fix(0, 0), { kind: 'attest', at: 500 }]);
    expect(attested.locked).toBe(false);
    const moving = run([fix(30, 1000)], attested);
    expect(moving).toMatchObject({ locked: true, attestedAt: null });
    expect(run([{ kind: 'attest', at: 2000 }], moving).locked).toBe(true);
  });

  it('forgets the last speed when location goes away, so a stale reading never decides', () => {
    const parked = run([fix(0, 0), { kind: 'tick', at: 5000 }]);
    expect(run([{ kind: 'source', source: 'unavailable', at: 6000 }], parked)).toMatchObject({ locked: true, speedMph: null });
  });

  it('honours tuned thresholds', () => {
    const tuned = { lockAboveMph: 10, unlockAfterSeconds: 10 };
    const s = [fix(8, 0), { kind: 'tick', at: 0 } as MotionEvent].reduce((st, e) => motionReducer(st, e, tuned), INITIAL_MOTION);
    expect(s.locked).toBe(true); // 8 mph is not stopped, so the initial lock holds
    const stopped = [fix(0, 0), { kind: 'tick', at: 9_999 } as MotionEvent].reduce((st, e) => motionReducer(st, e, tuned), INITIAL_MOTION);
    expect(stopped.locked).toBe(true);
  });

  it('reads iOS -1 and missing speeds as no speed', () => {
    expect(speedMph(-1)).toBeNull();
    expect(speedMph(undefined)).toBeNull();
    expect(speedMph(10)).toBeCloseTo(22.37, 1);
  });

  it('words the lock card by its reason', () => {
    expect(lockCopy({ reason: 'moving', source: 'gps' }).body).toContain('stopped');
    expect(lockCopy({ reason: 'unknown', source: 'no_permission' }).body).toContain('Location is off');
  });
});
