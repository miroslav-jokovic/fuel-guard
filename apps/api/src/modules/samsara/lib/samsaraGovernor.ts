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
 * ── PER PROCESS, NOT FLEET-WIDE — a known limitation (Q-ORC20) ──────────────────────────────────
 * Buckets are an in-memory Map in THIS process. So "half of Samsara's limit" holds per process, not across
 * the fleet: every api container and the worker each fill their own bucket at half the tier, and N processes
 * reading one tier at once may together ask for up to N halves — more than Samsara's whole limit from two.
 * What holds today: the Samsara collectors, IDLE-TEXTS and the ops runner all run in lane `general`
 * (schedulers.ts), one process fleet-wide, so the PLAYBOOKS' reads and the collectors' share one bucket; the
 * api containers' own calls (the map's live position, recon routes) draw on buckets of their own, which this
 * governor neither sees nor limits. A 429 closes only the bucket of the process that received it.
 * What removes the limitation: one bucket shared by every process — a row per (Samsara org, tier) taken
 * through one atomic database function, or a shared cache — with the in-process bucket kept only as the
 * fallback when that store cannot answer. Not built here: it is a new table and a database call on every
 * governed Samsara read, and the plan's open question Q-ORC20 asks which store before anyone builds it.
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
 * Takes one request's token. A waiting caller always takes it and is told how long to wait (tokens may go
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

/** Test helper. */
export function __resetSamsaraGovernor(): void {
  buckets.clear();
}
