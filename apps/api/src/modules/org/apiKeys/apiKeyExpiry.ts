import type { SupabaseClient } from "@supabase/supabase-js";
import { USER_ROLES, formatDisplayDateTime, isAdmin, organizationTimezone } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { notify } from "../../messaging/index.js";
import { usersInRoles } from "../memberLookup.js";

/**
 * Telling people an API token is about to stop (INTEGRATION-API-PLAN D-API20, API-3c; category
 * `api_token_expiring`, 0689).
 *
 * ── WHY ──────────────────────────────────────────────────────────────────────────────────────────
 * A token lives at most 365 days (Q-API5 (a)). An expired one gets the same 401 as a wrong one, so the
 * partner's integration stops and nothing on our side says so. D-API20: "Thirty days before a token
 * expires, its creator and the org's admins get the notice. Expiry is never silent."
 *
 * ── WHO, WHEN, HOW OFTEN ─────────────────────────────────────────────────────────────────────────
 * - Who: the org's admins (the only people who can Replace a token, `requireAdminOnly("api.tokens")`;
 *   derived from `isAdmin`, never typed), plus the token's creator if they are still a member.
 * - When: at 30, 7 and 1 day(s) left, and once on expiry. A token stopped by Revoke, or scheduled to
 *   stop by Replace, says nothing: someone already acted on it.
 * - How often: once per threshold per token. The dedupe key carries the token, its expiry and the
 *   threshold, so an hourly tick re-sends nothing.
 * - Expired tokens are noticed only within a week of expiry, so the first run cannot bring up old ones.
 *
 * Never throws into the scheduler: a notice that cannot be sent is logged.
 */

const ADMIN_ROLES = USER_ROLES.filter((r) => isAdmin(r));
const DAY = 86_400_000;
export const API_TOKEN_EXPIRY_THRESHOLDS = [30, 7, 1] as const;
const EXPIRED_LOOKBACK_DAYS = 7;

export interface ExpiringTokenRow {
  id: string;
  org_id: string;
  name: string;
  kind: "personal" | "system";
  expires_at: string;
  revoked_at: string | null;
  created_by: string | null;
}

export interface TokenNotice {
  title: string;
  body: string;
  severity: "warning" | "critical";
  dedupeKey: string;
}

/** The notice a token calls for at `now`, if any. Pure. */
export function tokenExpiryNotice(row: ExpiringTokenRow, now: number, timeZone: string): TokenNotice | null {
  if (row.revoked_at) return null;
  const expires = Date.parse(row.expires_at);
  const left = expires - now;
  const when = formatDisplayDateTime(row.expires_at, "—", timeZone);
  const fix = "Replace it on Settings › API access, give the new token to whoever runs the integration, and the old one stops when you choose.";
  if (left <= 0) {
    if (-left > EXPIRED_LOOKBACK_DAYS * DAY) return null;
    return {
      title: `API token "${row.name}" has expired`,
      body: `The API token "${row.name}" stopped working at ${when}. Every call with it is now refused, so the integration using it has stopped. Create a new token on Settings › API access.`,
      severity: "critical",
      dedupeKey: `api-token:${row.id}:${row.expires_at}:expired`,
    };
  }
  // The smallest threshold the token is inside: 30 → 7 → 1.
  const threshold = [...API_TOKEN_EXPIRY_THRESHOLDS].reverse().find((d) => left <= d * DAY);
  if (threshold === undefined) return null;
  return {
    title: threshold === 1 ? `API token "${row.name}" expires within a day` : `API token "${row.name}" expires in under ${threshold} days`,
    body: `The API token "${row.name}" stops working at ${when}. After that, the integration using it is refused. ${fix}`,
    severity: threshold <= 7 ? "critical" : "warning",
    dedupeKey: `api-token:${row.id}:${row.expires_at}:${threshold}`,
  };
}

/** One org's tokens: the notices due now, to the admins and each token's creator. Returns how many were sent. */
export async function alertExpiringTokens(admin: SupabaseClient, orgId: string, rows: readonly ExpiringTokenRow[], now: Date = new Date()): Promise<number> {
  try {
    const due = rows.filter((r) => r.org_id === orgId);
    if (due.length === 0) return 0;
    const { data: org } = await admin.from("organizations").select("operating_hours").eq("id", orgId).maybeSingle();
    const timeZone = organizationTimezone((org as { operating_hours?: object | null } | null)?.operating_hours);
    const notices = due.map((r) => ({ row: r, notice: tokenExpiryNotice(r, now.getTime(), timeZone) })).filter((x) => x.notice !== null);
    if (notices.length === 0) return 0;
    const admins = await usersInRoles(admin, orgId, ADMIN_ROLES);
    const members = new Set(await usersInRoles(admin, orgId, USER_ROLES));
    let sent = 0;
    for (const { row, notice } of notices) {
      const to = new Set(admins);
      if (row.created_by && members.has(row.created_by)) to.add(row.created_by);
      for (const userId of to) {
        const id = await notify(admin, { orgId, userId, category: "api_token_expiring", entityType: "api_key", entityId: row.id, ...notice! });
        if (id) sent++;
      }
    }
    return sent;
  } catch (e) {
    console.error(`[api-token-expiry] org ${orgId}: notice failed —`, e instanceof Error ? e.message : e);
    return 0;
  }
}

/** Every org's tokens that are within 30 days of expiry, or expired in the last week, not revoked. */
async function tokensNearExpiry(admin: SupabaseClient, now: Date): Promise<ExpiringTokenRow[]> {
  const { data, error } = await admin
    .from("api_keys")
    .select("id, org_id, name, kind, expires_at, revoked_at, created_by")
    .is("revoked_at", null)
    .lte("expires_at", new Date(now.getTime() + API_TOKEN_EXPIRY_THRESHOLDS[0] * DAY).toISOString())
    .gte("expires_at", new Date(now.getTime() - EXPIRED_LOOKBACK_DAYS * DAY).toISOString());
  if (error) throw new Error(error.message);
  return (data ?? []) as ExpiringTokenRow[];
}

export async function runApiTokenExpiryOnce(admin: SupabaseClient, now: Date = new Date()): Promise<number> {
  const rows = await tokensNearExpiry(admin, now);
  let sent = 0;
  for (const orgId of new Set(rows.map((r) => r.org_id))) sent += await alertExpiringTokens(admin, orgId, rows, now);
  return sent;
}

const TICK_MS = 60 * 60_000;
const BOOT_DELAY_MS = 5 * 60_000;

/** Hourly: the notices are deduped per threshold, so the tick only decides how soon one arrives. */
export function startApiTokenExpiryScheduler(env: Env): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  let inFlight = false;
  const run = async (): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    try {
      const sent = await runApiTokenExpiryOnce(getSupabaseAdmin(env));
      if (sent > 0) console.log(`[api-token-expiry] sent ${sent} notice(s)`);
    } catch (e) {
      console.error("[api-token-expiry] run failed:", e instanceof Error ? e.message : e);
    } finally {
      inFlight = false;
    }
  };
  setTimeout(() => void run(), BOOT_DELAY_MS).unref?.();
  setInterval(() => void run(), TICK_MS).unref?.();
  console.log("[api-token-expiry] notice job enabled, hourly");
}
