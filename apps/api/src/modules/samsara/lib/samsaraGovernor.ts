import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";

/**
 * The Samsara read governor (OPERATIONS-ORCHESTRATOR-PLAN D-ORC16, step ORC-M4): one token bucket per Samsara
 * organisation per endpoint tier, filled at HALF the tier's documented rate, and closed for a 429's
 * Retry-After so the NEXT caller waits too, not only the call that was refused. `samsaraFetch`
 * (samsaraHttp.ts) asks it before every attempt; it sits beside, not instead of, the per-token cadence
 * (SAMSARA_MAX_RPS), which guards Samsara's 150/s per token.
 *
 * ── Why half ─────────────────────────────────────────────────────────────────────────────────────
 * Samsara counts endpoint limits per ORGANISATION, and every integration on the account draws on them —
 * FleetPal reads Samsara with its own token (plan §3). Our 429 would also be theirs. Half leaves the other
 * integrations the rest without anyone having to measure them.
 *
 * ── Per tier, as D-ORC16 is written ──────────────────────────────────────────────────────────────
 * The bucket is per (organisation, tier), so every governed endpoint of one tier shares it. Samsara itself
 * counts each endpoint separately, so per tier is the STRICTER reading: it can never let us exceed half of an
 * endpoint's limit, and with today's two governed endpoints (both reads the playbooks make) it costs nothing.
 * If the table grows to endpoints that together want more than one endpoint's half, the key is
 * `bucketKey` below: one line to make it per endpoint.
 *
 * ── Which endpoints, and why only these ──────────────────────────────────────────────────────────
 * D-ORC16 protects the reads PLAYBOOKS add (positions, readings, faults), since Samsara is read-only for the
 * orchestrator. `GOVERNED` lists the endpoints a playbook reads today, with the tier the plan's research
 * gives them (§3: "most GETs 5/s", Level Two). An endpoint not in the list passes straight through, as it did
 * before: the collectors have run for months under the per-token cadence without a 429 on record, and
 * pacing every collector at half of a tier nobody here has re-checked would change all of them in a PR
 * about the orchestrator. A playbook that adds a Samsara read adds its endpoint here in the same PR.
 * The tiers were not re-checked against developers.samsara.com from this build (the host is outside the
 * build's network); ORC-M4's log names that.
 *
 * ── A 429 as a deferral, for the playbooks ───────────────────────────────────────────────────────
 * A collector WAITS, as it always has: a closed bucket or a 429 sleeps and retries. A playbook's read runs
 * inside `withSamsaraDeferral(fn)`, and there a closed or empty bucket, or a 429, throws
 * `SamsaraDeferredError` at once, carrying `SamsaraDeferral` — `{ kind: "deferred", until, reason }`, the
 * shape of D-ORC38's deferred outcome. Lane K's K6 maps it to `deferred`: the run waits until `until`,
 * no attempt is spent, and the runner's 30-second tick is never held asleep on Samsara.
 *
 * ── ONE BUDGET FOR EVERY PROCESS (Q-ORC20, ruled (a) 2026-12-03; table 0708) ─────────────────────
 * Until Q-ORC20 the bucket was an in-memory Map per process, so "half of Samsara's limit" held per process:
 * N processes reading one tier could ask for N halves, and a 429 closed only the bucket of the process that
 * got it. Now every process leases from one row per (Samsara organisation, tier) in `samsara_read_budget`,
 * through `lease_samsara_read_tokens` — the database refills it by its own clock and grants whole tokens under
 * a row lock, so two processes leasing at once never get more than the bucket holds.
 *   · A process asks for a BLOCK of `LEASE_BLOCK` tokens and spends them locally, so the database is asked
 *     about once per ten reads. A block is at most the bucket's capacity (one second of the governed rate), and
 *     what is left of it expires after `LEASE_TTL_MS`: a token held longer would be one the bucket has since
 *     refilled for somebody else. An expired token is wasted, never spent late — the safe direction.
 *   · A 429 is recorded in the row (`penalize_samsara_read_tier`): the tier is closed for EVERY process until
 *     its Retry-After, and its bucket starts again from empty. The process that got it also drops its block.
 *   · Every 429 is logged (`[samsara] 429`, samsaraHttp.ts), governed endpoint or not.
 *   · FALLBACK: when the function cannot answer (database down, a server with no Supabase configured — every
 *     unit test), this process's in-memory bucket (`governorTake`) decides, exactly as before Q-ORC20, and the
 *     error is logged (`[samsara-governor] shared budget unavailable`, at most once a minute per tier). A
 *     Samsara read never fails because the budget's database did.
 * The rates stay here: the function is handed `rateOf`/`capacityOf`, so no tier or rate is restated in SQL.
 */

export type SamsaraEndpointTier = "level_one" | "level_two" | "level_three" | "legacy_tier_1" | "legacy_tier_2";

/** Samsara's documented limits, requests per second (fetched 2026-12-02 for ORC-M2; plan §3). */
export const SAMSARA_TIER_RATE: Readonly<Record<SamsaraEndpointTier, number>> = {
  level_one: 100 / 60,
  level_two: 5,
  level_three: 10,
  legacy_tier_1: 25,
  legacy_tier_2: 50,
};

/** The share of each tier this app allows itself (D-ORC16). */
export const SAMSARA_GOVERNOR_SHARE = 0.5;

/** The endpoints the playbooks read, and their tiers. See the header for why the list is short. */
export const GOVERNED: ReadonlyArray<{ method: "GET"; path: string; tier: SamsaraEndpointTier; readBy: string }> = [
  // IDLE-TEXTS' and the idling playbook's live air/PTO read (`readIdleLiveStats`), and the send's live
  // re-check (`readVehicleNow`). Also the collectors' snapshot reads of the same endpoint.
  { method: "GET", path: "/fleet/vehicles/stats", tier: "level_two", readBy: "idling (readIdleLiveStats, readVehicleNow)" },
  // Our yards, read at most hourly per org (`yardFences`).
  { method: "GET", path: "/addresses", tier: "level_two", readBy: "idling (readSamsaraAddresses)" },
  // ORC-P3: the truck TPMS poll the `tires` playbook reads (tirePressureFeed.ts), ~10 requests every five minutes.
  { method: "GET", path: "/readings/latest", tier: "level_two", readBy: "tires (syncTirePressure)" },
];

/** The tier of a request this governor manages, or null for one it lets through. */
export function samsaraEndpointTier(method: string, url: URL | string): SamsaraEndpointTier | null {
  const path = (typeof url === "string" ? new URL(url) : url).pathname.replace(/\/+$/, "");
  const m = method.toUpperCase();
  return GOVERNED.find((g) => g.method === m && path === g.path)?.tier ?? null;
}

/** What a playbook read is told when Samsara must not be asked now. The shape of D-ORC38's `deferred`. */
export interface SamsaraDeferral {
  kind: "deferred";
  /** ISO time before which this tier must not be asked again. */
  until: string;
  /** `samsara_rate_limited`: Samsara answered 429. `samsara_governor`: our own bucket is empty or closed. */
  reason: "samsara_rate_limited" | "samsara_governor";
  tier: SamsaraEndpointTier | null;
}

export class SamsaraDeferredError extends Error {
  readonly deferral: SamsaraDeferral;
  constructor(deferral: SamsaraDeferral) {
    super(`Samsara deferred until ${deferral.until} (${deferral.reason}${deferral.tier ? `, ${deferral.tier}` : ""})`);
    this.name = "SamsaraDeferredError";
    this.deferral = deferral;
  }
}

/** The deferral behind an error, following `cause` (a reader may wrap it). Null for any other error. */
export function samsaraDeferralOf(e: unknown): SamsaraDeferral | null {
  let cur: unknown = e;
  for (let depth = 0; depth < 5 && cur; depth++) {
    if (cur instanceof SamsaraDeferredError) return cur.deferral;
    cur = (cur as { cause?: unknown }).cause;
  }
  return null;
}

const deferring = new AsyncLocalStorage<true>();

/** Runs `fn` so that its Samsara reads defer instead of waiting (see the header). */
export function withSamsaraDeferral<T>(fn: () => Promise<T>): Promise<T> {
  return deferring.run(true, fn);
}

export function samsaraDeferring(): boolean {
  return deferring.getStore() === true;
}

interface Bucket {
  tokens: number;
  at: number;
  /** A 429's Retry-After closes the bucket until this time. */
  closedUntil: number;
}

const buckets = new Map<string, Bucket>();

/** The organisation is the token's (one Samsara token per org); kept as a digest, never the secret itself. */
export function governorOrgKey(token: string): string {
  return createHash("sha256").update(token).digest("hex").slice(0, 16);
}

const bucketKey = (orgKey: string, tier: SamsaraEndpointTier) => `${orgKey}|${tier}`;
const rateOf = (tier: SamsaraEndpointTier) => SAMSARA_TIER_RATE[tier] * SAMSARA_GOVERNOR_SHARE;
/** One second of the governed rate, and never less than one request. */
const capacityOf = (tier: SamsaraEndpointTier) => Math.max(1, rateOf(tier));

function bucketAt(orgKey: string, tier: SamsaraEndpointTier, nowMs: number): Bucket {
  const key = bucketKey(orgKey, tier);
  const b = buckets.get(key) ?? { tokens: capacityOf(tier), at: nowMs, closedUntil: 0 };
  b.tokens = Math.min(capacityOf(tier), b.tokens + (Math.max(0, nowMs - b.at) / 1000) * rateOf(tier));
  b.at = nowMs;
  buckets.set(key, b);
  return b;
}

export type GovernorAnswer = { waitMs: number } | { deferUntil: number };

/**
 * The IN-PROCESS bucket — the fallback when the shared budget cannot answer (Q-ORC20), and the whole governor
 * on a server with no database. Takes one request's token. A waiting caller always takes it and is told how long to wait (tokens may go
 * below zero: that is the queue). A deferring caller takes it only if it is there now; otherwise it is told
 * when to come back and takes nothing.
 */
export function governorTake(orgKey: string, tier: SamsaraEndpointTier, nowMs: number, defer: boolean): GovernorAnswer {
  const b = bucketAt(orgKey, tier, nowMs);
  const emptyFor = b.tokens >= 1 ? 0 : ((1 - b.tokens) / rateOf(tier)) * 1000;
  if (defer && (b.closedUntil > nowMs || emptyFor > 0)) return { deferUntil: Math.max(b.closedUntil, nowMs + Math.ceil(emptyFor)) };
  b.tokens -= 1;
  return { waitMs: Math.max(b.closedUntil - nowMs, Math.ceil(emptyFor)) };
}

/** A 429 on this tier: nothing more goes to it until Retry-After has passed (Samsara's default 1 s). */
export function governorPenalize(orgKey: string, tier: SamsaraEndpointTier, retryAfterMs: number | null, nowMs: number): number {
  const b = bucketAt(orgKey, tier, nowMs);
  b.closedUntil = Math.max(b.closedUntil, nowMs + (retryAfterMs ?? 1000));
  return b.closedUntil;
}

/** The shared budget's two calls (samsaraBudget.ts implements them on 0708's functions). */
export interface SamsaraSharedBudget {
  lease(orgKey: string, tier: SamsaraEndpointTier, rate: number, capacity: number, want: number): Promise<{ granted: number; waitMs: number }>;
  /** Records a 429; returns when the tier opens again, in epoch ms. */
  penalize(orgKey: string, tier: SamsaraEndpointTier, retryAfterMs: number | null): Promise<number>;
}

/** How many tokens one lease asks for (Q-ORC20: "the database is asked about once per ten reads"). */
export const LEASE_BLOCK = 10;
/** How long a leased token may wait to be spent: the bucket's capacity is one second of the rate. */
export const LEASE_TTL_MS = 1000;
const FALLBACK_LOG_EVERY_MS = 60_000;

interface Lease {
  tokens: number;
  expiresAt: number;
  /** A 429 this process got or heard of: nothing goes to the tier before it. */
  closedUntil: number;
}
const leases = new Map<string, Lease>();
const fallbackLoggedAt = new Map<string, number>();

/** `taken: false` = nothing was granted: wait `waitMs`, then ask again. */
export type SharedGovernorAnswer = { waitMs: number; taken: boolean } | { deferUntil: number };

function leaseOf(key: string): Lease {
  const l = leases.get(key) ?? { tokens: 0, expiresAt: 0, closedUntil: 0 };
  leases.set(key, l);
  return l;
}

function logFallback(key: string, nowMs: number, e: unknown): void {
  if (nowMs - (fallbackLoggedAt.get(key) ?? -Infinity) < FALLBACK_LOG_EVERY_MS) return;
  fallbackLoggedAt.set(key, nowMs);
  console.error("[samsara-governor] shared budget unavailable, using this process's bucket", { tier: key.split("|")[1], error: e instanceof Error ? e.message : String(e) });
}

/**
 * One request's token, from the shared budget (Q-ORC20): this process's leased block first, then a new lease,
 * then — only when the budget cannot answer — the in-process bucket. A waiting caller told `taken: false`
 * sleeps `waitMs` and asks again; a deferring caller is told when to come back and takes nothing.
 */
export async function governorAcquire(budget: SamsaraSharedBudget | null, orgKey: string, tier: SamsaraEndpointTier, nowMs: number, defer: boolean): Promise<SharedGovernorAnswer> {
  if (!budget) return asShared(governorTake(orgKey, tier, nowMs, defer));
  const key = bucketKey(orgKey, tier);
  const l = leaseOf(key);
  if (l.closedUntil > nowMs) return defer ? { deferUntil: l.closedUntil } : { waitMs: l.closedUntil - nowMs, taken: false };
  if (l.tokens >= 1 && l.expiresAt > nowMs) {
    l.tokens -= 1;
    return { waitMs: 0, taken: true };
  }
  let got: { granted: number; waitMs: number };
  try {
    got = await budget.lease(orgKey, tier, rateOf(tier), capacityOf(tier), LEASE_BLOCK);
  } catch (e) {
    logFallback(key, nowMs, e);
    return asShared(governorTake(orgKey, tier, nowMs, defer));
  }
  if (got.granted > 0) {
    l.tokens = got.granted - 1;
    l.expiresAt = nowMs + LEASE_TTL_MS;
    return { waitMs: 0, taken: true };
  }
  const waitMs = Math.max(1, got.waitMs);
  return defer ? { deferUntil: nowMs + waitMs } : { waitMs, taken: false };
}

const asShared = (a: GovernorAnswer): SharedGovernorAnswer => ("deferUntil" in a ? a : { waitMs: a.waitMs, taken: true });

/**
 * A 429 on this tier (Q-ORC20): this process drops its block and closes the tier, the in-process bucket is
 * closed too (it is the fallback), and the shared row is closed for every process. Returns the later close.
 */
export async function governorPenalizeShared(budget: SamsaraSharedBudget | null, orgKey: string, tier: SamsaraEndpointTier, retryAfterMs: number | null, nowMs: number): Promise<number> {
  let until = governorPenalize(orgKey, tier, retryAfterMs, nowMs);
  if (budget) {
    try {
      until = Math.max(until, await budget.penalize(orgKey, tier, retryAfterMs));
    } catch (e) {
      logFallback(bucketKey(orgKey, tier), nowMs, e);
    }
  }
  const l = leaseOf(bucketKey(orgKey, tier));
  l.tokens = 0;
  l.closedUntil = Math.max(l.closedUntil, until);
  return until;
}

/** Test helper. */
export function __resetSamsaraGovernor(): void {
  buckets.clear();
  leases.clear();
  fallbackLoggedAt.clear();
}
