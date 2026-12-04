/**
 * Outbox retry policy — PURE functions, no native imports, so the rules that protect a driver's
 * unsynced work are unit-testable (plan §13.7). The SQLite layer (outbox.ts) and the engine
 * (sync.ts) both defer to these.
 */

export type OutboxStatus = 'pending' | 'in_flight' | 'failed' | 'dead' | 'done';

export interface OutboxRecord {
  /** Client-generated UUID. For a domain row this IS its primary key — the basis of idempotency. */
  id: string;
  kind: string;
  payload: unknown;
  /** Local file URIs staged for upload (receipt/stop photos). Deleted only after a confirmed sync. */
  fileUris: string[];
  status: OutboxStatus;
  attempts: number;
  nextAttemptAt: number;
  createdAt: number;
  lastError: string | null;
  /**
   * When the record's FIRST failed attempt happened (T1 N-17), or null while it has never failed. Kept
   * through every later failure, deferral and device wait, and cleared only by a manual retry, so
   * `notSentYet` can say "this has been failing for an hour" without counting attempts.
   */
  firstFailedAt: number | null;
}

/**
 * The load actions (T1 N-17, D-MK21). A transient failure of one of these NEVER dead-letters and backs
 * off to at most 15 minutes, because each is a driver's account of a stop that exists nowhere else: an
 * Arrive or a Complete parked in Needs attention after eight timeouts on a dead tower was work the office
 * never saw (round 3, R3-5). Their server side is idempotent on the record id (0661 `action_id`), so
 * retrying forever is free. A 4xx WITH a code still goes to Needs attention: the server said no, and a
 * retry will not change its mind. Listed by string so this file stays free of native imports; the
 * handler constants (handlers.ts) are pinned to these values by "every load action kind is in the
 * never-dead-letter list" in policy.test.ts.
 */
export const LOAD_ACTION_KINDS: ReadonlySet<string> = new Set([
  'load_accept',
  'load_decline',
  'load_start',
  'load_ack',
  // "Running late" (DF-10): retried like the rest; one that lands after its own time is refused by 0711 (DL017, a
  // 422) and goes to the visible dead list rather than telling dispatch a time already past.
  'load_late',
  'load_stop',
  'load_stop_photos',
]);

/** A load action's backoff ceiling: often enough to land soon after signal returns, rarely enough to spare the battery. */
export const LOAD_ACTION_MAX_DELAY_MS = 15 * 60 * 1000;

/**
 * After this long failing, a record tells the driver in words (T1 N-17): "Not sent yet. Keep the app open
 * where you have signal." A phone that cannot reach the API cannot tell the office, so the only person who
 * can act on it is the driver holding it (round 4's ruling on ROUND3 §2.6).
 */
export const NOT_SENT_YET_AFTER_MS = 60 * 60 * 1000;

/** True when a record has been failing for longer than `NOT_SENT_YET_AFTER_MS` and is not yet delivered. */
export function notSentYet(rec: Pick<OutboxRecord, 'status' | 'firstFailedAt'>, now: number): boolean {
  if (rec.status === 'done' || rec.firstFailedAt === null) return false;
  return now - rec.firstFailedAt >= NOT_SENT_YET_AFTER_MS;
}

/** After this many failed attempts a record stops retrying and waits for a human (never discarded). */
export const MAX_ATTEMPTS = 8;

const BASE_DELAY_MS = 2_000;
const MAX_DELAY_MS = 5 * 60 * 1000;

/**
 * Exponential backoff with ±25% jitter, capped at 5 minutes. Jitter matters: without it, every
 * queued record on every phone in the fleet retries in lockstep the instant a tower comes back
 * (thundering herd — plan §13.8).
 */
export function nextAttemptDelayMs(
  attempts: number,
  random: () => number = Math.random,
  maxDelayMs: number = MAX_DELAY_MS,
): number {
  // Capped before exponentiating: `2 ** attempts` of a record retried forever overflows to Infinity.
  const exponent = Math.min(Math.max(0, attempts - 1), 30);
  const raw = Math.min(BASE_DELAY_MS * 2 ** exponent, maxDelayMs);
  const jitter = 1 + (random() - 0.5) * 0.5; // 0.75 … 1.25
  return Math.round(raw * jitter);
}

/** A 4xx will not fix itself; network errors, timeouts, throttling and 5xx will. */
export function isTransient(status: number | undefined | null): boolean {
  if (status === undefined || status === null || status === 0) return true; // offline / timeout
  if (status === 408 || status === 425 || status === 429) return true;
  return status >= 500;
}

/** Records the engine may pick up right now. `in_flight` is excluded (already owned by a run). */
export function isEligible(rec: OutboxRecord, now: number): boolean {
  if (rec.status === 'done' || rec.status === 'dead' || rec.status === 'in_flight') return false;
  return rec.nextAttemptAt <= now;
}

/** Oldest-first so a driver's work syncs in the order it happened. */
export function pickNext(records: readonly OutboxRecord[], now: number): OutboxRecord | null {
  let best: OutboxRecord | null = null;
  for (const rec of records) {
    if (!isEligible(rec, now)) continue;
    if (!best || rec.createdAt < best.createdAt) best = rec;
  }
  return best;
}

export interface FailureOutcome {
  status: Extract<OutboxStatus, 'failed' | 'dead'>;
  attempts: number;
  nextAttemptAt: number;
  lastError: string;
  firstFailedAt: number;
}

/**
 * What happens to a record after a failed attempt.
 *  - transient  → `failed`, retried after a jittered backoff (until MAX_ATTEMPTS)
 *  - permanent  → `dead` immediately (a 422 will never succeed; surface it for manual review)
 *  - exhausted  → `dead` (stop burning battery; the record still exists and is never dropped)
 *  - a load action (`LOAD_ACTION_KINDS`) is never exhausted: transient failures retry forever, 15 min apart at most
 */
export function outcomeAfterFailure(
  rec: OutboxRecord,
  httpStatus: number | undefined | null,
  message: string,
  now: number,
  random: () => number = Math.random,
  retryAfterMs?: number,
): FailureOutcome {
  const attempts = rec.attempts + 1;
  const firstFailedAt = rec.firstFailedAt ?? now;

  // A 429 is the server saying "later", never "no" (D57). Two consequences, and both matter:
  //
  //  - It NEVER dead-letters. The backoff curve tops out at five minutes, so eight attempts at a
  //    daily cap burn through in about twenty minutes and would mark a driver's completed stop as
  //    "needs attention" — losing real work to a quota that clears at midnight.
  //  - It honours `Retry-After` when the server sends one. Nothing a client could compute would
  //    guess nine hours, and retrying every five minutes until then is battery spent on refusals.
  if (httpStatus === 429) {
    const delay = retryAfterMs && retryAfterMs > 0 ? retryAfterMs : nextAttemptDelayMs(attempts, random);
    return { status: 'failed', attempts, nextAttemptAt: now + delay, lastError: message, firstFailedAt };
  }

  const transient = isTransient(httpStatus);
  const loadAction = LOAD_ACTION_KINDS.has(rec.kind);
  if (!transient || (!loadAction && attempts >= MAX_ATTEMPTS)) {
    return { status: 'dead', attempts, nextAttemptAt: now, lastError: message, firstFailedAt };
  }
  const ceiling = loadAction ? LOAD_ACTION_MAX_DELAY_MS : MAX_DELAY_MS;
  return {
    status: 'failed',
    attempts,
    nextAttemptAt: now + nextAttemptDelayMs(attempts, random, ceiling),
    lastError: message,
    firstFailedAt,
  };
}

/**
 * How long a deferred record waits before it is looked at again.
 *
 * Thirty minutes, and the trade is stated rather than hidden: each deferred attempt re-runs the
 * record's idempotent steps (create, register, submit) before discovering it still cannot finish, so
 * a shorter interval buys latency with round trips a driver's data plan pays for. Thirty minutes
 * costs about forty-eight of those a day for one capture waiting on Wi-Fi, and means an original
 * lands within half an hour of the driver reaching it. There is no connectivity-transition trigger
 * on purpose: one more mechanism, waking a queue on an event, to save at most half an hour on an
 * artifact whose entire design is "upload it when it is free".
 */
export const DEFERRED_RETRY_MS = 30 * 60 * 1000;

export interface DeferralOutcome {
  status: Extract<OutboxStatus, 'pending'>;
  attempts: number;
  nextAttemptAt: number;
  lastError: string;
}

/**
 * What happens to a record whose remaining work is not YET possible — a third outcome beside success
 * and failure.
 *
 * ── WHY IT COULD NOT BE A FAILURE ─────────────────────────────────────────────────────────────
 * D-SCAN11 holds the untouched ORIGINAL of a capture back until the driver reaches an unmetered
 * connection, which may be days. Expressed as a failure that is eight attempts and a five-minute
 * backoff ceiling: about twenty minutes to `dead`, and a driver's completed capture reported as
 * "needs attention" for the crime of being on cellular. That is the same reasoning `outcomeAfterFailure`
 * already applies to a 429 — "the server saying later, never no" — and a metered connection is the
 * same sentence said by the network instead.
 *
 * So: **`attempts` is not incremented and the status stays `pending`.** A deferral is not a strike
 * against the record, it cannot dead-letter, and `countNeedsAttention` never sees it. It does stay in
 * `countPending`, which is honest — something really is undelivered — and `lastError` carries the
 * reason so a driver looking at the sync screen reads "waiting for Wi-Fi" rather than a blank.
 */
export function outcomeAfterDeferral(rec: OutboxRecord, reason: string, now: number): DeferralOutcome {
  return { status: 'pending', attempts: rec.attempts, nextAttemptAt: now + DEFERRED_RETRY_MS, lastError: reason };
}

/**
 * How long a record waits while this phone is stopped as a fourth device (IA-S6), before it is tried again.
 * A minute: the driver is looking at the screen that asks them to sign another device out, and once they have,
 * their work should go within a minute — not a backoff curve's five, nor a deferral's thirty.
 */
export const DEVICE_LIMIT_RETRY_MS = 60 * 1000;

/**
 * What happens to a record that failed while the API was refusing this PHONE, not the record (IA-S6, 403
 * `device_limit`). Put back as it was — pending, its attempt count untouched — because the refusal says nothing
 * about the work: a 403 would otherwise be permanent and dead-letter a driver's stop at once.
 */
export function outcomeWhileDeviceLimited(rec: OutboxRecord, now: number): DeferralOutcome {
  return {
    status: 'pending',
    attempts: rec.attempts,
    nextAttemptAt: now + DEVICE_LIMIT_RETRY_MS,
    lastError: 'Waiting: this phone is signed out until another device is.',
  };
}

/** Records the driver should be told about ("2 pending", "1 needs attention"). */
export function countPending(records: readonly OutboxRecord[]): number {
  return records.filter((r) => r.status !== 'done' && r.status !== 'dead').length;
}

export function countNeedsAttention(records: readonly OutboxRecord[]): number {
  return records.filter((r) => r.status === 'dead').length;
}
