import { useEffect, useSyncExternalStore } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import * as Location from 'expo-location';
import type { MotionLockTunables } from '@silvicom/shared';
import { INITIAL_MOTION, motionReducer, type MotionEvent, type MotionState } from './motionModel';

/**
 * The shared motion service (enterprise plan S6, NAV-16): ONE GPS watch for the whole app, read by every
 * locked surface through `useMotion()`. The rules are `motionModel.ts`'s; this file only feeds it.
 *
 * ── WHILE IN USE ONLY ─────────────────────────────────────────────────────────────────────────────
 * The watch runs while the app is in the foreground and stops when it goes to the background (S6.1): the
 * lock is about what is on screen, and background location is a permission the app does not ask for
 * (app.config.ts blocks it). Coming back to the foreground re-reads the permission, because a driver may
 * have changed it in Settings in between. Nothing is stored or sent: the state below holds one speed.
 *
 * Permission is NEVER requested here. It is asked for on the lock card ("Turn on location"), where the
 * driver can see why — a prompt at launch, before any locked surface, is the one most often refused.
 */

let state: MotionState = INITIAL_MOTION;
let tunables: MotionLockTunables = { lockAboveMph: 5, unlockAfterSeconds: 3 };
const listeners = new Set<() => void>();

function dispatch(event: MotionEvent): void {
  const next = motionReducer(state, event, tunables);
  if (next === state) return;
  state = next;
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

let watch: Location.LocationSubscription | null = null;
let starting = false;

async function startWatch(): Promise<void> {
  if (watch || starting) return;
  starting = true;
  try {
    const permission = await Location.getForegroundPermissionsAsync();
    if (!permission.granted) {
      dispatch({ kind: 'source', source: 'no_permission', at: Date.now() });
      return;
    }
    if (!(await Location.hasServicesEnabledAsync())) {
      dispatch({ kind: 'source', source: 'unavailable', at: Date.now() });
      return;
    }
    // High accuracy is what reports a Doppler speed; once a second is what makes "3 s stopped" mean 3 s.
    watch = await Location.watchPositionAsync(
      { accuracy: Location.Accuracy.High, timeInterval: 1000, distanceInterval: 0 },
      (position) => dispatch({ kind: 'fix', speedMps: position.coords.speed, at: position.timestamp || Date.now() }),
    );
  } catch {
    // A platform error is "we do not know", which the model reads as locked — never as moving freely.
    dispatch({ kind: 'source', source: 'unavailable', at: Date.now() });
  } finally {
    starting = false;
  }
}

function stopWatch(): void {
  watch?.remove();
  watch = null;
}

/**
 * Start the service for a signed-in session. Returns its teardown. `currentTunables` is the org's
 * `core.app` motionLock config (`motionLockTunables`), re-read on every event so a bootstrap refresh
 * takes effect without a restart.
 */
export function initMotion(currentTunables: () => MotionLockTunables): () => void {
  tunables = currentTunables();
  void startWatch();
  const appState = AppState.addEventListener('change', (status: AppStateStatus) => {
    if (status === 'active') void startWatch();
    else stopWatch();
  });
  // The model needs a clock while it waits (3 s stopped, an attestation lapsing); fixes alone stop
  // arriving when the GPS loses the sky.
  const timer = setInterval(() => {
    tunables = currentTunables();
    dispatch({ kind: 'tick', at: Date.now() });
  }, 1000);
  return () => {
    appState.remove();
    clearInterval(timer);
    stopWatch();
    state = INITIAL_MOTION;
  };
}

/** Root-layout hook: runs the service while a driver session is ready. */
export function useMotionService(ready: boolean, currentTunables: MotionLockTunables): void {
  useEffect(() => {
    tunables = currentTunables;
  }, [currentTunables]);
  useEffect(() => (ready ? initMotion(() => tunables) : undefined), [ready]);
}

export interface MotionView extends MotionState {
  /** "I've parked" (D58): opens the lock while the GPS does not say moving. */
  attest: () => void;
  /** Ask for location from the lock card, then start the watch if it was granted. */
  requestPermission: () => Promise<void>;
}

const getSnapshot = (): MotionState => state;

export function useMotion(): MotionView {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return {
    ...snapshot,
    attest: () => dispatch({ kind: 'attest', at: Date.now() }),
    requestPermission: async () => {
      const result = await Location.requestForegroundPermissionsAsync().catch(() => null);
      if (result?.granted) await startWatch();
      else dispatch({ kind: 'source', source: 'no_permission', at: Date.now() });
    },
  };
}
