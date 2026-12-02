import { describe, expect, it } from 'vitest';
import {
  MAX_ATTEMPTS,
  countNeedsAttention,
  countPending,
  isEligible,
  isTransient,
  nextAttemptDelayMs,
  DEFERRED_RETRY_MS,
  outcomeAfterDeferral,
  outcomeAfterFailure,
  outcomeWhileDeviceLimited,
  DEVICE_LIMIT_RETRY_MS,
  pickNext,
  LOAD_ACTION_KINDS,
  LOAD_ACTION_MAX_DELAY_MS,
  NOT_SENT_YET_AFTER_MS,
  notSentYet,
  type OutboxRecord,
} from './policy';

function rec(over: Partial<OutboxRecord> = {}): OutboxRecord {
  return {
    id: 'r1',
    kind: 'test',
    payload: {},
    fileUris: [],
    status: 'pending',
    attempts: 0,
    nextAttemptAt: 0,
    createdAt: 1000,
    lastError: null,
    firstFailedAt: null,
    ...over,
  };
}

describe('backoff', () => {
  it('grows exponentially and caps at 5 minutes', () => {
    const mid = () => 0.5; // no jitter
    expect(nextAttemptDelayMs(1, mid)).toBe(2000);
    expect(nextAttemptDelayMs(2, mid)).toBe(4000);
    expect(nextAttemptDelayMs(3, mid)).toBe(8000);
    expect(nextAttemptDelayMs(20, mid)).toBe(300_000);
  });

  it('applies ±25% jitter so a fleet does not retry in lockstep', () => {
    expect(nextAttemptDelayMs(3, () => 0)).toBe(6000); // 8000 * 0.75
    expect(nextAttemptDelayMs(3, () => 1)).toBe(10_000); // 8000 * 1.25
  });

  it('never returns a negative or zero delay', () => {
    for (let a = 1; a <= 12; a++) {
      expect(nextAttemptDelayMs(a, () => 0)).toBeGreaterThan(0);
    }
  });
});

describe('error classification', () => {
  it('treats offline/timeout/throttle/server errors as transient', () => {
    for (const s of [undefined, null, 0, 408, 425, 429, 500, 502, 503]) {
      expect(isTransient(s)).toBe(true);
    }
  });

  it('treats client errors as permanent', () => {
    for (const s of [400, 401, 403, 404, 409, 422]) {
      expect(isTransient(s)).toBe(false);
    }
  });
});

describe('outcomeAfterFailure', () => {
  it('schedules a retry for a transient failure', () => {
    const out = outcomeAfterFailure(rec(), 503, 'server error', 10_000, () => 0.5);
    expect(out.status).toBe('failed');
    expect(out.attempts).toBe(1);
    expect(out.nextAttemptAt).toBe(12_000);
  });

  it('NEVER dead-letters a 429, however many attempts it has burned (D57)', () => {
    // The backoff curve tops out at five minutes, so eight attempts at a daily cap burn through in
    // about twenty minutes. Dead-lettering there would put a driver's completed stop in "needs
    // attention" over a quota that clears at midnight.
    const exhausted = { ...rec(), attempts: MAX_ATTEMPTS + 3 };
    const out = outcomeAfterFailure(exhausted, 429, "today's maximum", 10_000);
    expect(out.status).toBe('failed');
  });

  it('honours a server Retry-After over its own backoff', () => {
    const out = outcomeAfterFailure(rec(), 429, 'daily cap', 10_000, () => 0.5, 9 * 3_600_000);
    expect(out.nextAttemptAt).toBe(10_000 + 9 * 3_600_000);
  });

  it('falls back to backoff when a 429 arrives without a Retry-After', () => {
    const out = outcomeAfterFailure(rec(), 429, 'slow down', 10_000, () => 0.5);
    expect(out.status).toBe('failed');
    expect(out.nextAttemptAt).toBeGreaterThan(10_000);
    expect(out.nextAttemptAt).toBeLessThanOrEqual(10_000 + 5 * 60_000);
  });

  it('ignores a nonsensical Retry-After rather than scheduling in the past', () => {
    const out = outcomeAfterFailure(rec(), 429, 'slow down', 10_000, () => 0.5, 0);
    expect(out.nextAttemptAt).toBeGreaterThan(10_000);
  });

  it('dead-letters a permanent failure immediately — no pointless retries', () => {
    const out = outcomeAfterFailure(rec(), 422, 'validation failed', 10_000);
    expect(out.status).toBe('dead');
    expect(out.attempts).toBe(1);
  });

  it('dead-letters once attempts are exhausted', () => {
    const out = outcomeAfterFailure(rec({ attempts: MAX_ATTEMPTS - 1 }), 500, 'boom', 10_000);
    expect(out.status).toBe('dead');
    expect(out.attempts).toBe(MAX_ATTEMPTS);
  });

  it('keeps the error message for the needs-attention list (never silently drops work)', () => {
    expect(outcomeAfterFailure(rec(), 422, 'bad vehicle', 1).lastError).toBe('bad vehicle');
  });
});

describe('eligibility & ordering', () => {
  it('excludes done, dead, and in-flight records', () => {
    expect(isEligible(rec({ status: 'done' }), 5000)).toBe(false);
    expect(isEligible(rec({ status: 'dead' }), 5000)).toBe(false);
    expect(isEligible(rec({ status: 'in_flight' }), 5000)).toBe(false);
    expect(isEligible(rec({ status: 'pending' }), 5000)).toBe(true);
    expect(isEligible(rec({ status: 'failed' }), 5000)).toBe(true);
  });

  it('respects the backoff window', () => {
    const r = rec({ status: 'failed', nextAttemptAt: 9000 });
    expect(isEligible(r, 8999)).toBe(false);
    expect(isEligible(r, 9000)).toBe(true);
  });

  it('picks the oldest eligible record so work syncs in the order it happened', () => {
    const a = rec({ id: 'a', createdAt: 300 });
    const b = rec({ id: 'b', createdAt: 100 });
    const c = rec({ id: 'c', createdAt: 200, status: 'in_flight' });
    expect(pickNext([a, b, c], 1000)?.id).toBe('b');
  });

  it('returns null when everything is backed off or finished', () => {
    expect(pickNext([rec({ status: 'done' }), rec({ nextAttemptAt: 99_999 })], 1000)).toBeNull();
  });
});

describe('counters surfaced to the driver', () => {
  const set = [
    rec({ id: '1', status: 'pending' }),
    rec({ id: '2', status: 'failed' }),
    rec({ id: '3', status: 'in_flight' }),
    rec({ id: '4', status: 'done' }),
    rec({ id: '5', status: 'dead' }),
  ];

  it('counts unfinished work as pending (done and dead excluded)', () => {
    expect(countPending(set)).toBe(3);
  });

  it('counts dead-lettered work as needing attention', () => {
    expect(countNeedsAttention(set)).toBe(1);
  });
});

describe('idempotency contract', () => {
  it('a replayed record keeps the same id — the server upsert key', () => {
    // The engine never regenerates ids on retry: the client UUID is the domain row's PK, so a
    // duplicate delivery collides and no-ops instead of double-writing (plan §13.3.2).
    const original = rec({ id: 'fixed-uuid', attempts: 0 });
    const afterFailure = {
      ...original,
      ...outcomeAfterFailure(original, 500, 'timeout', 1000, () => 0.5),
    };
    expect(afterFailure.id).toBe(original.id);
    expect(afterFailure.attempts).toBe(1);
  });
});

/**
 * A deferral is the third outcome, and every assertion here is about it NOT behaving like a failure.
 *
 * D-SCAN11 holds a capture's untouched ORIGINAL back until the driver reaches an unmetered
 * connection, which can be days. As a failure that is eight attempts against a five-minute backoff
 * ceiling — roughly twenty minutes to `dead` — and a driver's completed capture reported as "needs
 * attention" for being on cellular. The same reasoning the 429 case above already carries.
 */
describe('outcomeAfterDeferral', () => {
  it('does not count as an attempt, so a week on cellular cannot exhaust the record', () => {
    const out = outcomeAfterDeferral(rec({ attempts: 3 }), 'Waiting for Wi-Fi', 10_000);
    expect(out.attempts).toBe(3);
  });

  it('stays pending, so it can never dead-letter however long it waits', () => {
    // Deliberately started past MAX_ATTEMPTS: the guard is the absence of a counter, not a threshold
    // this happens to sit below.
    const out = outcomeAfterDeferral(rec({ attempts: MAX_ATTEMPTS + 5 }), 'Waiting for Wi-Fi', 10_000);
    expect(out.status).toBe('pending');
    expect(out.attempts).toBe(MAX_ATTEMPTS + 5);
  });

  it('is counted as pending work and never as needing attention', () => {
    const deferred = rec({ status: 'pending', lastError: 'Waiting for Wi-Fi' });
    expect(countPending([deferred])).toBe(1);
    expect(countNeedsAttention([deferred])).toBe(0);
  });

  it('is not eligible again until the retry interval has passed', () => {
    const out = outcomeAfterDeferral(rec(), 'Waiting for Wi-Fi', 10_000);
    expect(out.nextAttemptAt).toBe(10_000 + DEFERRED_RETRY_MS);
    const parked = rec({ nextAttemptAt: out.nextAttemptAt });
    expect(isEligible(parked, 10_000 + DEFERRED_RETRY_MS - 1)).toBe(false);
    expect(isEligible(parked, 10_000 + DEFERRED_RETRY_MS)).toBe(true);
  });

  it('keeps the reason, so the sync screen says what is being waited for', () => {
    expect(outcomeAfterDeferral(rec(), 'Waiting for Wi-Fi to upload 3 original pages', 0).lastError)
      .toBe('Waiting for Wi-Fi to upload 3 original pages');
  });
});

describe('a phone stopped as a fourth device (IA-S6)', () => {
  it('a 403 is otherwise permanent — which is why the refusal of a PHONE must not reach this rule', () => {
    expect(outcomeAfterFailure(rec({ attempts: 0 }), 403, 'device_limit', 5_000).status).toBe('dead');
  });

  it('puts the record back as it was: pending, its attempts untouched, tried again within a minute', () => {
    const out = outcomeWhileDeviceLimited(rec({ attempts: 4 }), 5_000);
    expect(out).toMatchObject({ status: 'pending', attempts: 4, nextAttemptAt: 5_000 + DEVICE_LIMIT_RETRY_MS });
    expect(DEVICE_LIMIT_RETRY_MS).toBe(60_000);
  });

  it('can wait for ever without a record ever needing attention', () => {
    let r = rec({ attempts: MAX_ATTEMPTS - 1 });
    for (let i = 0; i < 100; i++) r = { ...r, ...outcomeWhileDeviceLimited(r, i * DEVICE_LIMIT_RETRY_MS) };
    expect(countNeedsAttention([r])).toBe(0);
    expect(r.attempts).toBe(MAX_ATTEMPTS - 1);
  });
});

// T1 N-17 (D-MK21): a driver's account of a stop exists nowhere else, so a load action never gives up on
// a blip; only a refusal with a code parks it in Needs attention.
describe('load actions never give up (T1 N-17)', () => {
  const NOW = 10_000_000;
  const stopRec = (over: Partial<OutboxRecord> = {}) => rec({ kind: 'load_stop', ...over });

  it('a load_stop record is never dead-lettered by a 500', () => {
    const out = outcomeAfterFailure(stopRec({ attempts: 50 }), 500, 'Server error', NOW, () => 0.5);
    expect(out.status).toBe('failed');
    expect(out.attempts).toBe(51);
  });

  it('a stop action is never dead-lettered by timeouts, however many', () => {
    let r = stopRec();
    for (let i = 0; i < MAX_ATTEMPTS * 10; i += 1) {
      const out = outcomeAfterFailure(r, 0, 'timeout', NOW + i, () => 0.5);
      expect(out.status).toBe('failed');
      r = { ...r, ...out };
    }
  });

  it('a load_stop record with a refusal code goes to Needs attention', () => {
    expect(outcomeAfterFailure(stopRec(), 409, 'This load has moved on', NOW).status).toBe('dead');
    expect(outcomeAfterFailure(stopRec(), 404, 'That load is not assigned to you', NOW).status).toBe('dead');
  });

  it('a load_stop backoff caps at 15 minutes', () => {
    const out = outcomeAfterFailure(stopRec({ attempts: 40 }), 503, 'down', NOW, () => 0.5);
    expect(out.nextAttemptAt - NOW).toBe(LOAD_ACTION_MAX_DELAY_MS);
    expect(LOAD_ACTION_MAX_DELAY_MS).toBe(15 * 60 * 1000);
  });

  it('a record failing for over 60 minutes says Not sent yet', () => {
    const first = outcomeAfterFailure(stopRec(), 0, 'network', NOW);
    expect(first.firstFailedAt).toBe(NOW);
    // A later failure keeps the FIRST failure's time, so the clock is not restarted by each retry.
    const later = outcomeAfterFailure(stopRec({ ...first }), 0, 'network', NOW + 5_000);
    expect(later.firstFailedAt).toBe(NOW);
    expect(notSentYet({ status: 'failed', firstFailedAt: NOW }, NOW + NOT_SENT_YET_AFTER_MS - 1)).toBe(false);
    expect(notSentYet({ status: 'failed', firstFailedAt: NOW }, NOW + NOT_SENT_YET_AFTER_MS)).toBe(true);
    expect(notSentYet({ status: 'failed', firstFailedAt: null }, NOW * 10)).toBe(false);
    expect(notSentYet({ status: 'done', firstFailedAt: NOW }, NOW * 10)).toBe(false);
  });

  it('every load action kind is in the never-dead-letter list', async () => {
    // handlers.ts imports native modules; read its constants from the source instead of importing it.
    const { readFileSync } = await import('node:fs');
    const src = readFileSync(new URL('./handlers.ts', import.meta.url), 'utf8');
    const kinds = [...src.matchAll(/export const (LOAD_\w+_KIND) = '([a-z_]+)'/g)].map((m) => m[2]);
    expect(kinds.length).toBeGreaterThanOrEqual(6);
    for (const kind of kinds) expect(LOAD_ACTION_KINDS.has(kind ?? "")).toBe(true);
  });

  it('other kinds still dead-letter once attempts are exhausted', () => {
    expect(outcomeAfterFailure(rec({ kind: 'shift_start', attempts: MAX_ATTEMPTS - 1 }), 500, 'x', NOW).status).toBe('dead');
  });
});
