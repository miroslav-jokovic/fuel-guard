import type { MotionLockTunables } from '@silvicom/shared';

/**
 * The driving lock's state machine (enterprise plan S6.2, D-DA5; D58 re-scoped). PURE — no native
 * imports — so every rule a driver meets in a moving truck is a unit test, not a road test.
 *
 * ── THE RULES ─────────────────────────────────────────────────────────────────────────────────────
 *  · moving   — a GPS speed above `lockAboveMph` locks at once. Locking late is the unsafe direction.
 *  · stopped  — the lock lifts only after `unlockAfterSeconds` of speeds at or under STOPPED_MPH: a truck
 *               creeping in traffic, or one red light's first second, must not flicker the screen open.
 *  · no fix   — the last state holds (S6.2). A tunnel or a garage does not unlock a moving truck, and a
 *               parked one that loses its fix stays open.
 *  · unknown  — before the first fix, with permission refused, or with location off, the state is
 *               LOCKED (D58, D-DA5 "permission refused or no fix: locked"). Never a dead end: the driver
 *               can say "I've parked" (`attest`).
 *  · attested — "I've parked" opens the lock until the GPS next reports moving. Without any GPS the
 *               attestation lapses after ATTESTATION_TTL_MS, so a single tap at a fuel stop does not
 *               turn the lock off for the rest of a permission-refused day.
 *
 * Speeds come from the phone's own GPS (`coords.speed`, m/s), never Samsara: the lock must hold with no
 * signal (S6.1).
 */

/** GPS speed noise at a standstill is 0–1 mph; at or under this the truck counts as stopped. */
export const STOPPED_MPH = 1;

/** How long "I've parked" holds when there is no GPS to end it sooner. */
export const ATTESTATION_TTL_MS = 15 * 60 * 1000;

const MPS_TO_MPH = 2.236_936;

export type MotionSource = 'gps' | 'no_permission' | 'unavailable';

export interface MotionState {
  /** Is typing, capture and message reading locked right now? */
  locked: boolean;
  /** Why the screen reads as it does — the lock card words depend on it. */
  reason: 'moving' | 'settling' | 'stopped' | 'unknown' | 'attested';
  /** Where speed comes from. Anything but `gps` keeps the lock closed unless attested. */
  source: MotionSource;
  /** Last measured speed, mph, or null before any fix. */
  speedMph: number | null;
  /** When speeds first fell to STOPPED_MPH in the current stop, or null while moving / unknown. */
  stoppedSince: number | null;
  /** When the driver last said "I've parked", or null. */
  attestedAt: number | null;
}

export const INITIAL_MOTION: MotionState = {
  locked: true,
  reason: 'unknown',
  source: 'unavailable',
  speedMph: null,
  stoppedSince: null,
  attestedAt: null,
};

export type MotionEvent =
  | { kind: 'fix'; speedMps: number | null; at: number }
  | { kind: 'source'; source: MotionSource; at: number }
  | { kind: 'attest'; at: number }
  | { kind: 'tick'; at: number };

/** A GPS speed in m/s as mph, or null when the platform did not measure one (iOS sends -1). */
export function speedMph(speedMps: number | null | undefined): number | null {
  if (speedMps === null || speedMps === undefined || !Number.isFinite(speedMps) || speedMps < 0) return null;
  return speedMps * MPS_TO_MPH;
}

/** Is there a GPS speed to decide with? (A fix without a speed keeps the previous one: "hold the last state".) */
function live(state: MotionState): boolean {
  return state.source === 'gps' && state.speedMph !== null;
}

/** Re-derive `locked` and `reason` from the facts held in the state, in the order the rules above give. */
function settle(state: MotionState, tunables: MotionLockTunables, at: number): MotionState {
  // 1. Moving: lock at once, and a moving fix ends any attestation.
  if (live(state) && state.speedMph! > tunables.lockAboveMph) {
    return { ...state, locked: true, reason: 'moving', stoppedSince: null, attestedAt: null };
  }
  // 2. "I've parked": with live GPS it holds until rule 1 ends it; without GPS it lapses after the TTL.
  const lapsed = state.attestedAt !== null && !live(state) && at - state.attestedAt >= ATTESTATION_TTL_MS;
  const attestedAt = lapsed ? null : state.attestedAt;
  if (attestedAt !== null) return { ...state, attestedAt, locked: false, reason: 'attested' };
  // 3. Nothing to decide with: locked.
  if (!live(state)) return { ...state, attestedAt, locked: true, reason: 'unknown' };
  // 4. Stopped long enough: open.
  if (state.stoppedSince !== null && at - state.stoppedSince >= tunables.unlockAfterSeconds * 1000) {
    return { ...state, attestedAt, locked: false, reason: 'stopped' };
  }
  // 5. Creeping, or stopped but not for long enough: the lock stays as it was.
  return { ...state, attestedAt, reason: state.locked ? 'settling' : 'stopped' };
}

export function motionReducer(state: MotionState, event: MotionEvent, tunables: MotionLockTunables): MotionState {
  switch (event.kind) {
    case 'source':
      // Losing permission or the location service is "unknown", never a silent unlock. Regaining it waits
      // for a fix; the last speed is forgotten so a stale reading cannot decide.
      return settle(
        event.source === state.source ? state : { ...state, source: event.source, speedMph: null, stoppedSince: null },
        tunables,
        event.at,
      );
    case 'fix': {
      const mph = speedMph(event.speedMps);
      // A fix without a speed is "no fix" for the lock: hold the last state (S6.2).
      if (mph === null) return settle({ ...state, source: 'gps' }, tunables, event.at);
      const stoppedSince = mph <= STOPPED_MPH ? (state.stoppedSince ?? event.at) : null;
      return settle({ ...state, source: 'gps', speedMph: mph, stoppedSince }, tunables, event.at);
    }
    case 'attest':
      // The attestation cannot beat a live moving fix: the driver cannot tap the lock away at 60 mph.
      if (state.source === 'gps' && state.speedMph !== null && state.speedMph > tunables.lockAboveMph) return state;
      return settle({ ...state, attestedAt: event.at }, tunables, event.at);
    case 'tick':
      return settle(state, tunables, event.at);
  }
}

/** The words of the lock card, by why it is locked. */
export function lockCopy(state: Pick<MotionState, 'reason' | 'source'>): { title: string; body: string } {
  if (state.reason === 'moving' || state.reason === 'settling') {
    return { title: 'Pull over to finish this', body: 'This opens again once the truck has stopped.' };
  }
  if (state.source === 'no_permission') {
    return {
      title: 'Pull over to finish this',
      body: 'Location is off for Silvicom 360, so it cannot tell when the truck is parked. Turn it on, or tell it you have parked.',
    };
  }
  return { title: 'Pull over to finish this', body: 'Checking whether the truck is moving. If you are parked, say so.' };
}
