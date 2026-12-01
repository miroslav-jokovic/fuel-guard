import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * What each API token did today, for the Activity tab (INTEGRATION-API-PLAN D-API20, migration 0680).
 *
 * Counted in memory per (token, UTC day) and flushed once a minute through `api_key_usage_add` — a
 * set-based increment, never a client `.upsert()` (lint:upserts) — so a partner calling 300 times a
 * minute costs one database call a minute, not 300. `last_used_at` / `last_used_ip` ride the same
 * flush: the Tokens tab shows them to the minute, which is all it claims.
 *
 * ⚠ A process that dies between flushes loses up to a minute of COUNTS. That is acceptable for a
 * usage tally; the audit rows (`meta.api_key_id`) are the record of what a token did, and they are
 * written in the request.
 */
export const USAGE_FLUSH_MS = 60_000;

type Bucket = { orgId: string; calls: number; ok: number; unauthorized: number; forbidden: number; rateLimited: number };

const counts = new Map<string, Bucket>(); // `${keyId}|${day}`
const lastSeen = new Map<string, { orgId: string; at: string; ip: string | null }>();
let timer: NodeJS.Timeout | null = null;
let flushAdmin: SupabaseClient | null = null;

/** Count one finished request for a token. `orgId` is the token's own org ("" when refused), never the caller's input. */
export function recordApiKeyCall(
  admin: SupabaseClient,
  keyId: string,
  orgId: string,
  status: number,
  ip: string | null,
  now: Date = new Date(),
): void {
  const day = now.toISOString().slice(0, 10);
  const k = `${keyId}|${day}`;
  const b = counts.get(k) ?? { orgId, calls: 0, ok: 0, unauthorized: 0, forbidden: 0, rateLimited: 0 };
  b.calls += 1;
  if (status < 400) b.ok += 1;
  else if (status === 401) b.unauthorized += 1;
  else if (status === 403) b.forbidden += 1;
  else if (status === 429) b.rateLimited += 1;
  counts.set(k, b);
  // A refused token is counted but not "used": last-used means a call it was let in to make.
  if (orgId && status !== 401) lastSeen.set(keyId, { orgId, at: now.toISOString(), ip });
  flushAdmin = admin;
  if (!timer) {
    timer = setInterval(() => void flushApiKeyUsage(), USAGE_FLUSH_MS);
    timer.unref();
  }
}

/** Write what has been counted. Called by the timer, and by shutdown and tests. */
export async function flushApiKeyUsage(admin: SupabaseClient | null = flushAdmin): Promise<void> {
  if (!admin) return;
  const batch = [...counts.entries()];
  const seen = [...lastSeen.entries()];
  counts.clear();
  lastSeen.clear();
  for (const [k, b] of batch) {
    const [keyId, day] = k.split("|");
    const { error } = await admin.rpc("api_key_usage_add", {
      p_key: keyId,
      p_day: day,
      p_calls: b.calls,
      p_ok: b.ok,
      p_unauthorized: b.unauthorized,
      p_forbidden: b.forbidden,
      p_rate_limited: b.rateLimited,
    });
    if (error) console.error(`[api-keys] usage flush failed for ${keyId} ${day}`, error.message);
  }
  for (const [keyId, s] of seen) {
    const { error } = await admin
      .from("api_keys")
      .update({ last_used_at: s.at, last_used_ip: s.ip })
      .eq("id", keyId)
      .eq("org_id", s.orgId);
    if (error) console.error(`[api-keys] last-used update failed for ${keyId}`, error.message);
  }
}

/** For tests. */
export function resetApiKeyUsage(): void {
  counts.clear();
  lastSeen.clear();
  if (timer) clearInterval(timer);
  timer = null;
  flushAdmin = null;
}
