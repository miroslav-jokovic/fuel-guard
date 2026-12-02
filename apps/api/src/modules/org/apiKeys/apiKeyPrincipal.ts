import { BlockList, isIP } from "node:net";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  APP_SECTIONS,
  USER_ROLES,
  isNarrowedToken,
  mergedSectionClaim,
  resolveSectionAccess,
  withTokenScope,
  type AppSection,
  type AuthContext,
  type SectionAccess,
  type SectionClaim,
  type UserRole,
} from "@silvicom/shared";
import { toOverrides, toUserSectionClaim } from "../routes/sectionAccess.js";

/**
 * Who an API token is (INTEGRATION-API-PLAN D-API1, D-API2, D-API4, D-API18, D-API22; migrations 0680, 0683).
 *
 * A token resolves to the SAME `AuthContext` a signed-in person's JWT does — the member it belongs to,
 * the role it was approved to act as, and that member's section claim built exactly as the sign-in
 * hook builds it (`custom_access_token_hook`, 0393: role overrides, then the person's own, never for
 * `admin`/`driver`) — plus the token's cap (`withTokenScope`). Every gate downstream then answers it
 * with no knowledge that a token is involved.
 *
 * ── WHAT REFUSES A TOKEN, IN ORDER ────────────────────────────────────────────────────────────────
 *   unknown hash · revoked · expired · member removed or suspended · member's role ≠ the approved
 *   `acts_as_role` (a re-roled member's tokens stop, D-API18) · a `driver` role (D-API2) · the org's
 *   `api_access` module off (D-API4) · the caller's address outside the token's IP list.
 *
 * ── FAILS CLOSED ──────────────────────────────────────────────────────────────────────────────────
 * `membershipVerdict` answers a failed read "current", because a JWT is proof by itself and failing
 * closed would sign everyone out on a database blip. A token is NOT proof by itself — without its
 * row there is no org, no member and no role — so a failed read here is `unavailable` (503), never a
 * guess.
 *
 * ── CACHE ─────────────────────────────────────────────────────────────────────────────────────────
 * A resolved token is cached per process for 15 s, the same window `membershipVerdict` gives a
 * removed member: revoking, suspending or re-roling takes effect within 15 s on every API process,
 * and at once on the one that did it (`forgetApiKey`). A refusal is never cached.
 */
export const API_KEY_CACHE_MS = 15_000;

export interface ApiKeyInfo {
  id: string;
  kind: "personal" | "system";
  mayStepUp: boolean;
  rateLimitPerMinute: number;
  narrowed: boolean;
}

export type ApiKeyVerdict =
  | { ok: true; auth: AuthContext; key: ApiKeyInfo; ipAllowlist: string[] }
  | { ok: false; reason: "unknown" | "revoked" | "expired" | "access_changed" | "not_allowed" | "api_access_off" | "unavailable"; keyId?: string };

interface KeyRow {
  id: string;
  org_id: string;
  kind: "personal" | "system";
  acts_as_role: string;
  section_ceiling: SectionClaim | null;
  ip_allowlist: string[] | null;
  may_step_up: boolean;
  rate_limit_per_minute: number;
  expires_at: string;
  revoked_at: string | null;
  system_user_id: string | null;
  memberships: { user_id: string; org_id: string; role: string; suspended_at: string | null } | null;
}

const KEY_COLS =
  "id, org_id, kind, acts_as_role, section_ceiling, ip_allowlist, may_step_up, rate_limit_per_minute, expires_at, revoked_at, system_user_id, " +
  "memberships(user_id, org_id, role, suspended_at)";

const cache = new Map<string, { until: number; verdict: Extract<ApiKeyVerdict, { ok: true }> }>();

/** Forget a token on this process at once — called after revoking or changing it (API-2b). */
export function forgetApiKey(keyId: string): void {
  for (const [hash, v] of cache) if (v.verdict.key.id === keyId) cache.delete(hash);
}

/** For tests. */
export function resetApiKeyCache(): void {
  cache.clear();
}

const isUserRole = (r: string): r is UserRole => (USER_ROLES as readonly string[]).includes(r);

/**
 * The member's section claim, as `custom_access_token_hook` mints it for a person (0393). With no
 * `userId` (a system token, D-API22, or a role chosen in the scope grid), the role's own answers only.
 */
async function memberSectionClaim(
  admin: SupabaseClient,
  orgId: string,
  userId: string | null,
  role: UserRole,
): Promise<SectionClaim | null> {
  if (role === "admin" || role === "driver") return {};
  const [roleRes, userRes] = await Promise.all([
    admin.from("org_section_access").select("role, section, access").eq("org_id", orgId).eq("role", role),
    userId
      ? admin.from("user_section_access").select("user_id, section, access").eq("org_id", orgId).eq("user_id", userId)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (roleRes.error || userRes.error) return null;
  const roleClaim = toOverrides((roleRes.data ?? []) as Array<{ role: string; section: string; access: string }>)[role] ?? {};
  const userClaim = toUserSectionClaim((userRes.data ?? []) as Array<{ user_id: string; section: string; access: string }>);
  return mergedSectionClaim(roleClaim, userClaim);
}

/**
 * What a role — or one member in it — reaches in each section BEFORE any token cap: the most the scope
 * grid may tick (D-API18). Built by the same claim rule `resolveApiKey` uses below, so the grid's
 * ceiling and what the API then enforces cannot disagree. Null when the permission tables cannot be read.
 */
export async function uncappedAccess(
  admin: SupabaseClient,
  orgId: string,
  role: UserRole,
  userId: string | null,
  sections: readonly AppSection[],
): Promise<Partial<Record<AppSection, SectionAccess>> | null> {
  const claim = await memberSectionClaim(admin, orgId, userId, role);
  if (claim === null) return null;
  return Object.fromEntries(sections.map((s) => [s, resolveSectionAccess(role, s, claim)]));
}

/** The platform switch (D-API4), asked through the same `org_module_enabled` every module gate asks. */
async function apiAccessOn(admin: SupabaseClient, orgId: string): Promise<boolean | null> {
  const res = await admin.rpc("org_module_enabled", { p_org: orgId, p_module: "api_access" });
  if (res.error) return null;
  return res.data === true;
}

/** Is `ip` inside one of the token's networks? An empty list admits every address. */
export function addressAllowed(ip: string | undefined, allowlist: readonly string[]): boolean {
  if (allowlist.length === 0) return true;
  if (!ip) return false;
  const addr = ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4 ? ip.slice(7) : ip;
  const family = isIP(addr);
  if (family === 0) return false;
  const list = new BlockList();
  for (const net of allowlist) {
    const [base = "", bits] = net.split("/");
    const f = isIP(base);
    if (f === 0) continue;
    list.addSubnet(base, Number(bits ?? (f === 4 ? 32 : 128)), f === 4 ? "ipv4" : "ipv6");
  }
  return list.check(addr, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Whom the token acts as. A personal token: its member, still in this org, not suspended, and still in
 * the role the token was approved for (a re-roled member's tokens stop, D-API18). A system token
 * (D-API22, 0683): its own sign-in-disabled principal, in the role it was approved for — it has no
 * membership to drift. A system token issued with a membership (possible before 0683, never done) is
 * held to the personal rule.
 */
function principalOf(row: KeyRow): { userId: string; role: UserRole } | null {
  if (row.kind === "system" && row.system_user_id) {
    return isUserRole(row.acts_as_role) ? { userId: row.system_user_id, role: row.acts_as_role } : null;
  }
  const m = row.memberships;
  if (!m || m.org_id !== row.org_id || m.suspended_at !== null || m.role !== row.acts_as_role || !isUserRole(m.role)) return null;
  return { userId: m.user_id, role: m.role };
}

export async function resolveApiKey(admin: SupabaseClient, hash: string, now: number = Date.now()): Promise<ApiKeyVerdict> {
  const hit = cache.get(hash);
  if (hit && hit.until > now) return hit.verdict;

  const res = await admin.from("api_keys").select(KEY_COLS).eq("key_hash", hash).maybeSingle();
  if (res.error) return { ok: false, reason: "unavailable" };
  const row = res.data as KeyRow | null;
  if (!row) return { ok: false, reason: "unknown" };
  // A Replace schedules revocation in the future (D-API20, 0683): revoked FROM that moment on.
  if (row.revoked_at !== null && Date.parse(row.revoked_at) <= now) return { ok: false, reason: "revoked", keyId: row.id };
  if (Date.parse(row.expires_at) <= now) return { ok: false, reason: "expired", keyId: row.id };

  const principal = principalOf(row);
  if (!principal) return { ok: false, reason: "access_changed", keyId: row.id };
  const { userId, role } = principal;
  if (role === "driver") return { ok: false, reason: "not_allowed", keyId: row.id };

  const [on, claim] = await Promise.all([apiAccessOn(admin, row.org_id), memberSectionClaim(admin, row.org_id, userId, role)]);
  if (on === null || claim === null) return { ok: false, reason: "unavailable", keyId: row.id };
  if (!on) return { ok: false, reason: "api_access_off", keyId: row.id };

  const sections = withTokenScope(claim, row.section_ceiling ?? {}, APP_SECTIONS, (s) => resolveSectionAccess(role, s, claim));
  const verdict: Extract<ApiKeyVerdict, { ok: true }> = {
    ok: true,
    auth: { userId, email: null, orgId: row.org_id, role, sections, issuedAt: null, sessionId: null, aal: null },
    key: {
      id: row.id,
      kind: row.kind,
      mayStepUp: row.may_step_up,
      rateLimitPerMinute: row.rate_limit_per_minute,
      narrowed: isNarrowedToken(sections),
    },
    ipAllowlist: row.ip_allowlist ?? [],
  };
  // Never cached past a scheduled revocation.
  const until = Math.min(now + API_KEY_CACHE_MS, row.revoked_at ? Date.parse(row.revoked_at) : Infinity);
  cache.set(hash, { until, verdict });
  return verdict;
}

