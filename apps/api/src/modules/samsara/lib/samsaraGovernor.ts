/**
 * The Samsara rate governor (OPERATIONS-ORCHESTRATOR-PLAN D-ORC16, ORC-M2): one bucket per token per
 * endpoint, paced at HALF of Samsara's documented endpoint limit, and closed for Retry-After after a 429.
 * `samsaraFetch` (samsaraHttp.ts) asks it before every attempt; it sits beside, not instead of, the
 * existing per-token cadence (SAMSARA_MAX_RPS, 20/s default against Samsara's 150/s per token).
 *
 * ── Why half ─────────────────────────────────────────────────────────────────────────────────────
 * Samsara counts endpoint limits PER ORGANISATION, and every integration on the account draws on them —
 * FleetPal reads Samsara with its own token (plan §3, developers.samsara.com/docs/rate-limits). Our 429
 * would also be theirs. Half leaves the other integrations the rest without anyone having to measure them.
 *
 * ── Why the table names only a few endpoints ─────────────────────────────────────────────────────
 * Samsara's table (fetched 2026-12-02): Level One 100/min (almost every write), Level Two 5/s (most list
 * GETs), Level Three 10/s, legacy Tier 1 25/s, Tier 2 50/s. The collectors have run for months under the
 * per-token cadence without a 429 on record; classifying every list GET as Level Two here would pace the
 * stats and positions feeds to 2.5/s in a PR about driver messages — a behaviour change to every
 * collector, unmeasured. So this governs the endpoints the orchestrator adds (messages) and every write
 * (the class it will grow), and an unlisted endpoint returns `null` and keeps today's behaviour.
 * Classifying the read endpoints is named for the platform-reliability work in the ORC-M2 log entry.
 *
 * ── In-process, stated plainly ───────────────────────────────────────────────────────────────────
 * Buckets live in this process. The messages poll runs in the one scheduler process (WORKER-DEPLOYMENT)
 * and sends run in the runner's process; if those are two processes, each takes its half of 100/min for
 * POST messages — still 100/min at most, and the idling playbook sends tens per day.
 */

export type SamsaraEndpointTier = "level_one" | "level_two" | "level_three" | "legacy_tier_1" | "legacy_tier_2";

/** Samsara's documented limits, requests per second. */
export const SAMSARA_TIER_RATE: Readonly<Record<SamsaraEndpointTier, number>> = {
  level_one: 100 / 60,
  level_two: 5,
  level_three: 10,
  legacy_tier_1: 25,
  legacy_tier_2: 50,
};

/** Share of each endpoint's limit this app allows itself (D-ORC16). */
export const SAMSARA_GOVERNOR_SHARE = 0.5;

/** `/v1/fleet/messages?x=1` → `/v1/fleet/messages`; numeric or id-like path segments become `:id`. */
export function samsaraEndpointKey(method: string, url: URL | string): string {
  const path = (typeof url === "string" ? new URL(url) : url).pathname.replace(/\/+$/, "");
  const shaped = path.split("/").map((seg) => (/^\d+$/.test(seg) || /^[0-9a-f-]{20,}$/i.test(seg) ? ":id" : seg)).join("/");
  return `${method.toUpperCase()} ${shaped}`;
}

/** The documented tier of an endpoint this governor manages, or null (see header). */
export function samsaraEndpointTier(key: string): SamsaraEndpointTier | null {
  const [method, path = ""] = key.split(" ");
  if (path === "/v1/fleet/messages" || path === "/messages") return method === "GET" ? "level_two" : "level_one";
  if (method === "POST" && path === "/v1/fleet/hos_logs") return "legacy_tier_1";
  if (method !== "GET") return "level_one";
  return null;
}

interface Bucket {
  /** Earliest time the next request on this endpoint may start. */
  nextAt: number;
  /** A 429's Retry-After closes the bucket until this time. */
  closedUntil: number;
}

const buckets = new Map<string, Bucket>();

/**
 * Reserves the next slot for one request and returns how long to wait before sending it (0 = now).
 * Burst 1: requests on one endpoint are spaced evenly at the governed rate, which is the strictest token
 * bucket and the right one for a limit counted per minute.
 */
export function governorReserve(tokenKey: string, endpointKey: string, nowMs: number = Date.now()): number {
  const tier = samsaraEndpointTier(endpointKey);
  if (!tier) return 0;
  const interval = 1000 / (SAMSARA_TIER_RATE[tier] * SAMSARA_GOVERNOR_SHARE);
  const id = `${tokenKey}|${endpointKey}`;
  const b = buckets.get(id) ?? { nextAt: 0, closedUntil: 0 };
  const start = Math.max(nowMs, b.nextAt, b.closedUntil);
  b.nextAt = start + interval;
  buckets.set(id, b);
  return start - nowMs;
}

/** A 429 on this endpoint: nothing more goes to it until Retry-After has passed (default 1 s, Samsara's sample). */
export function governorPenalize(tokenKey: string, endpointKey: string, retryAfterMs: number | null, nowMs: number = Date.now()): void {
  const id = `${tokenKey}|${endpointKey}`;
  const b = buckets.get(id) ?? { nextAt: 0, closedUntil: 0 };
  b.closedUntil = Math.max(b.closedUntil, nowMs + (retryAfterMs ?? 1000));
  buckets.set(id, b);
}

/** Test helper. */
export function __resetSamsaraGovernor(): void {
  buckets.clear();
}
