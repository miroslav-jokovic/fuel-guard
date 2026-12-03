import type { OpsFactSource } from "./playbookContract.js";

/**
 * D-ORC36 (ORC-K6): one circuit breaker per org × data source, DERIVED from the freshness readers that already
 * exist (the feed-pulse readers of D-ORC27, `readSamsaraFeedHealth`) — never a second record of a feed's health.
 *
 * ── "OLDER THAN ITS LIMIT ON 2 TICKS IN A ROW", WITHOUT REMEMBERING TICKS ──────────────────────────────
 * The plan opens the breaker when the source's newest data is older than its limit on two ticks in a row. A
 * source's age only grows between deliveries, so "stale at this tick AND at the one before" is exactly "older
 * than its limit plus one tick now". Read that way the breaker needs no state: a runner that restarts, or a
 * second one, derives the same answer from the same feed, the moment it opens is a fact (`openedAt`), and the
 * first fresh read closes it because the age is small again.
 *
 * A feed that is switched off (no bound) has nothing to wait for and never opens one; the facts' own freshness
 * hold (`freshnessHold`, D-ORC6) still answers for a run. A feed that never delivered is open, since when is
 * unknown (`openedAt` null).
 *
 * Pure: no clock, no I/O.
 */
export interface OpsSourceFreshness {
  source: OpsFactSource;
  /** The feed's name in words, for the engine case's subject (`SamsaraFeedHealth.label`). */
  label: string;
  /** When the source last delivered; null when it never has. */
  lastSuccessAt: string | null;
  /** The source's own staleness bound (`SamsaraFeedHealth.targetMs`); null when the feed is switched off. */
  targetMs: number | null;
}

export interface OpsBreakerState {
  source: OpsFactSource;
  label: string;
  open: boolean;
  /** When it opened (lastSuccessAt + bound + one tick); null when closed, or open on a feed that never delivered. */
  openedAt: string | null;
}

export function opsBreaker(f: OpsSourceFreshness, now: Date, tickMs: number): OpsBreakerState {
  const closed: OpsBreakerState = { source: f.source, label: f.label, open: false, openedAt: null };
  if (f.targetMs === null) return closed;
  if (f.lastSuccessAt === null) return { ...closed, open: true };
  const opensAt = Date.parse(f.lastSuccessAt) + f.targetMs + tickMs;
  return now.getTime() >= opensAt ? { ...closed, open: true, openedAt: new Date(opensAt).toISOString() } : closed;
}

/** While a breaker is open, a run asks again this often; the first fresh read lets it gather (D-ORC36). */
export const OPS_BREAKER_RECHECK_MIN = 5;

/**
 * D-ORC43: a verify step that says what the last one said — the same hold, on the same facts — is written at
 * most this often. A change is written at once. The run still re-checks every `holdRecheckMin`.
 */
export const OPS_VERIFY_HEARTBEAT_MIN = 15;
