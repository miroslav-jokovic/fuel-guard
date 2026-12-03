import type { Env } from "../../../env.js";
import { samsaraBudgetFor } from "./samsaraBudget.js";
import { __resetSamsaraGovernor, governorAcquire, governorOrgKey, governorPenalizeShared, samsaraDeferring, samsaraEndpointTier, SamsaraDeferredError } from "./samsaraGovernor.js";

/**
 * Central Samsara HTTP client. EVERY Samsara call (sync, recon, diagnostics) goes through here so a
 * single place enforces:
 *  - **Rate limiting** — a steady per-token cadence (SAMSARA_MAX_RPS) shared across schedulers, recon and
 *    backfill, so a deep re-scoring run can't collectively blow the token's limit and start failing.
 *  - **Resilience** — 429 (honoring Retry-After) and 5xx/network errors are retried with exponential
 *    backoff + jitter, up to SAMSARA_MAX_RETRIES; an exhausted call returns its last response so the
 *    caller throws and the surrounding JOB fails visibly instead of silently returning null.
 *  - **A deadline.** Every other outbound client here sets one (mailer 10s, openMeteo 15s, soapClient,
 *    lovesApiClient, kwikTripIngest, roadRangerIngest, postedPriceFetch); this one did not, which is
 *    the expensive omission: a hung Samsara connection sat until undici's 300s header/body timeout, and
 *    with SAMSARA_MAX_RETRIES=4 that is five attempts x five minutes for ONE page. The stats-history
 *    fetchers issue two paginated sequences per batch, so one wedged batch could burn ~50 minutes
 *    before throwing — long enough that a deploy restart reclaimed the job first and the ledger
 *    recorded "interrupted (lease expired)" instead of the real cause (incident 2026-08-10).
 *  - **The read governor** (D-ORC16, ORC-M4, `samsaraGovernor.ts`) — half of each governed endpoint tier per
 *    Samsara organisation, shared by every process through the database since Q-ORC20 (0708), closed for
 *    Retry-After after a 429. A caller inside `withSamsaraDeferral` (a playbook's read) is told to come back
 *    later (`SamsaraDeferredError`) instead of waiting or retrying.
 *  - **Every 429 is logged** (Q-ORC20): `[samsara] 429` with the path, tier, Retry-After and attempt — governed
 *    endpoint or not — so "how often does Samsara refuse us" is a log query, not a guess.
 */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// Per-token pacing: `nextFreeAt[token]` is the earliest wall-clock time the next request may start. Each
// call reserves the following slot, so N concurrent callers on one token are serialized to the cadence.
const nextFreeAt = new Map<string, number>();

function reserveSlot(tokenKey: string, rps: number): number {
  const interval = 1000 / Math.max(0.1, rps);
  const now = Date.now();
  const start = Math.max(now, nextFreeAt.get(tokenKey) ?? 0);
  nextFreeAt.set(tokenKey, start + interval);
  return start - now; // ms to wait before issuing
}

/** Exponential backoff with full jitter, capped. `attempt` is 0-based. Exported for tests. */
export function backoffMs(attempt: number, baseMs = 500, capMs = 15000): number {
  const exp = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.round(exp / 2 + Math.random() * (exp / 2));
}

/** Parse a Retry-After header (delta-seconds or HTTP-date) into ms, or null. Exported for tests. */
export function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const secs = Number(value);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : null;
}

export interface SamsaraFetchOpts {
  init?: RequestInit;
  /** Retry 429/5xx/network with backoff (default true). Set false for diagnostics that report raw status. */
  retry?: boolean;
  /** Injectable fetch, for tests. */
  fetchImpl?: typeof fetch;
  /**
   * Rate-limit lane. "live" (default) — schedulers, interactive recon; gets the reserved live share.
   * "backfill" — bulk re-sync; gets only the leftover share so it can never starve live traffic.
   */
  priority?: "live" | "backfill";
  /** Optional endpoint-specific cap, applied below the configured lane rate. */
  maxRps?: number;
  /** Per-attempt deadline in ms. Defaults to SAMSARA_REQUEST_TIMEOUT_MS; 0 disables (tests only). */
  timeoutMs?: number;
}

/** Effective per-second cadence for a lane: live gets SAMSARA_LIVE_RPS_FRACTION of the cap, backfill the
 *  rest. The two lanes are paced on SEPARATE slots, so combined they never exceed the cap and live is
 *  always guaranteed its share regardless of backfill load. */
export function laneRps(env: Env, priority: "live" | "backfill"): number {
  const frac = env.SAMSARA_LIVE_RPS_FRACTION;
  const live = env.SAMSARA_MAX_RPS * frac;
  return Math.max(0.1, priority === "backfill" ? env.SAMSARA_MAX_RPS - live : live);
}

/** Rate-limited, retrying Samsara GET/POST. Adds the Bearer token; returns the final Response. */
export async function samsaraFetch(
  env: Env,
  token: string,
  url: URL | string,
  opts: SamsaraFetchOpts = {},
): Promise<Response> {
  const priority = opts.priority ?? "live";
  const laneRate = laneRps(env, priority);
  const rps =
    opts.maxRps != null && Number.isFinite(opts.maxRps)
      ? Math.min(laneRate, Math.max(0.1, opts.maxRps))
      : laneRate;
  const slotKey = `${token}:${priority}`; // shared token pacing slot per lane
  const maxRetries = opts.retry === false ? 0 : env.SAMSARA_MAX_RETRIES;
  const doFetch = opts.fetchImpl ?? fetch;
  const headers = { Authorization: `Bearer ${token}`, ...(opts.init?.headers ?? {}) };
  // Per ATTEMPT, not per call: a timed-out attempt is a network error, so it flows into the same
  // retry/backoff path as any other. An aborted attempt therefore costs seconds, not five minutes.
  const timeoutMs = opts.timeoutMs ?? env.SAMSARA_REQUEST_TIMEOUT_MS;
  const tier = samsaraEndpointTier(opts.init?.method ?? "GET", url);
  const orgKey = tier ? governorOrgKey(token) : "";
  const budget = tier ? samsaraBudgetFor(env) : null;
  const defer = samsaraDeferring();
  let attempt = 0;
  for (;;) {
    if (tier) {
      for (;;) {
        const g = await governorAcquire(budget, orgKey, tier, Date.now(), defer);
        if ("deferUntil" in g) throw new SamsaraDeferredError({ kind: "deferred", until: new Date(g.deferUntil).toISOString(), reason: "samsara_governor", tier });
        if (g.waitMs > 0) await sleep(g.waitMs);
        if (g.taken) break; // nothing granted: ask the shared budget again after the wait
      }
    }
    const wait = reserveSlot(slotKey, rps);
    if (wait > 0) await sleep(wait);
    let res: Response;
    try {
      res = await doFetch(url, {
        ...opts.init,
        headers,
        ...(timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {}),
      });
    } catch (e) {
      if (attempt >= maxRetries) throw e;
      await sleep(backoffMs(attempt++));
      continue;
    }
    if (res.status === 429) {
      // `headers?.`: the fakes in samsara tests are bare `{ ok, status }`; Retry-After is optional (1 s default).
      const ra = parseRetryAfter(res.headers?.get("retry-after") ?? null);
      console.warn("[samsara] 429", { path: new URL(String(url)).pathname, tier, retryAfterMs: ra, attempt, deferring: defer });
    }
    if (res.status === 429 && (tier || defer)) {
      const ra = parseRetryAfter(res.headers?.get("retry-after") ?? null);
      const until = tier ? await governorPenalizeShared(budget, orgKey, tier, ra, Date.now()) : Date.now() + (ra ?? 1000);
      if (defer) throw new SamsaraDeferredError({ kind: "deferred", until: new Date(until).toISOString(), reason: "samsara_rate_limited", tier });
    }
    if ((res.status === 429 || res.status >= 500) && attempt < maxRetries) {
      const ra = parseRetryAfter(res.headers.get("retry-after"));
      await sleep(ra ?? backoffMs(attempt));
      attempt++;
      continue;
    }
    return res; // 2xx, a non-retryable 4xx, or an exhausted 429/5xx (caller throws on !ok)
  }
}

/** Test helper — clears per-token pacing state so tests don't leak reserved slots into each other. */
export function __resetSamsaraPacing(): void {
  nextFreeAt.clear();
  __resetSamsaraGovernor();
}
