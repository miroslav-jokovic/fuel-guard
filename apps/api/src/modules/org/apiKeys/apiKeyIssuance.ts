import { randomUUID } from "node:crypto";
import type { Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isRosterIssuedRole,
  tokenStatus,
  type ApiTokenView,
  type IssuedToken,
  type TokenFor,
  type TokenSettings,
} from "@silvicom/shared";
import { apiKeyEnvironmentHere, generateApiKey } from "../../../lib/apiKey.js";
import { writeAudit } from "../../../lib/audit.js";
import { apiError } from "../../../lib/http.js";
import { memberLabels } from "../../../lib/memberLabels.js";
import { forgetApiKey } from "./apiKeyPrincipal.js";

/**
 * Issuing, replacing and revoking API tokens (INTEGRATION-API-PLAN D-API4, D-API19, D-API20, D-API22; API-2b).
 *
 * Every function here is called from a route already gated on admin + step-up + `api_access` on, and
 * refused to API tokens (D-API2): a leaked token cannot mint its successor. Each act writes one audit
 * row; issuing shows the token ONCE, in the response, and stores only its hash.
 */

/** Answer an IssuanceError as its status and code; rethrow anything else to the async handler. */
export const sendIssuanceError = (res: Response, e: unknown): void => {
  if (e instanceof IssuanceError) {
    res.status(e.status).json(apiError(e.code, e.message));
    return;
  }
  throw e;
};

export class IssuanceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** A system token's principal: an auth user that can never sign in and has no membership (D-API22, 0683). */
const BAN_FOREVER = "876000h"; // ~100 years; the same mechanism driverCredentials.ts uses to stop a driver login
const PRINCIPAL_DOMAIN = "api.silvicom.invalid"; // RFC 2606 reserved: nothing can ever be delivered here

async function createSystemPrincipal(admin: SupabaseClient, orgId: string, partnerName: string, actorId: string): Promise<string> {
  const { data, error } = await admin.auth.admin.createUser({
    email: `system+${randomUUID()}@${PRINCIPAL_DOMAIN}`,
    email_confirm: true,
    ban_duration: BAN_FOREVER,
    app_metadata: { kind: "api_system", org_id: orgId },
  });
  if (error || !data?.user) throw new IssuanceError(500, "principal_failed", "Could not create the system identity for this token.");
  const userId = data.user.id;
  // The name every "who did this" line shows. A failure here is cosmetic, never a reason to fail the issue.
  const { error: nameErr } = await admin
    .from("user_profiles")
    .insert({ user_id: userId, full_name: `${partnerName} (API)`, updated_at: new Date().toISOString(), updated_by: actorId });
  if (nameErr) console.error(`[api-keys] principal ${userId} not named: ${nameErr.message}`);
  return userId;
}

interface Principal {
  kind: "personal" | "system";
  membershipId: string | null;
  systemUserId: string | null;
  role: string;
  /** Set when this call created the principal, so a failed insert can remove it again. */
  created: boolean;
}

async function principalFor(admin: SupabaseClient, orgId: string, who: TokenFor, actorId: string): Promise<Principal> {
  if (who.kind === "system") {
    const userId = await createSystemPrincipal(admin, orgId, who.partnerName, actorId);
    return { kind: "system", membershipId: null, systemUserId: userId, role: who.role, created: true };
  }
  const { data, error } = await admin
    .from("memberships")
    .select("id, role, suspended_at")
    .eq("org_id", orgId)
    .eq("user_id", who.userId)
    .maybeSingle();
  if (error) throw new IssuanceError(500, "db_error", "Could not read that member.");
  const m = data as { id: string; role: string; suspended_at: string | null } | null;
  if (!m) throw new IssuanceError(404, "not_found", "That person is not a member of this organisation.");
  if (m.suspended_at) throw new IssuanceError(409, "member_suspended", "That member is suspended.");
  if (isRosterIssuedRole(m.role)) throw new IssuanceError(422, "token_not_allowed", "API tokens are not issued to drivers.");
  return { kind: "personal", membershipId: m.id, systemUserId: null, role: m.role, created: false };
}

/**
 * A partner starts without Settings (D-API16): Settings holds the keys, the permission matrix and the
 * members, and a partner reaching them could widen its own access. An admin who wants it sends it
 * explicitly. A person's own token keeps what was sent.
 */
function ceilingFor(who: TokenFor, ceiling: TokenSettings["ceiling"]): TokenSettings["ceiling"] {
  if (who.kind === "system" && ceiling.settings === undefined) return { ...ceiling, settings: "none" };
  return ceiling;
}

export interface IssueArgs {
  orgId: string;
  actorId: string;
  who: TokenFor;
  settings: TokenSettings;
  replacesKeyId?: string | null;
  /** For a replacement: the predecessor's principal, reused rather than created again. */
  reuse?: Omit<Principal, "created">;
}

export async function issueToken(admin: SupabaseClient, a: IssueArgs): Promise<IssuedToken> {
  const p: Principal = a.reuse ? { ...a.reuse, created: false } : await principalFor(admin, a.orgId, a.who, a.actorId);
  const environment = apiKeyEnvironmentHere();
  const { token, hash, prefix } = generateApiKey(environment);
  const now = new Date();
  const { data, error } = await admin
    .from("api_keys")
    .insert({
      org_id: a.orgId,
      membership_id: p.membershipId,
      system_user_id: p.systemUserId,
      kind: p.kind,
      acts_as_role: p.role,
      replaces_key_id: a.replacesKeyId ?? null,
      name: a.settings.name,
      environment,
      key_hash: hash,
      key_prefix: prefix,
      // A replacement copies its predecessor's scopes exactly; only a NEW partner gets the Settings default.
      section_ceiling: a.reuse ? a.settings.ceiling : ceilingFor(a.who, a.settings.ceiling),
      ip_allowlist: a.settings.ipAllowlist,
      may_step_up: a.settings.mayStepUp,
      rate_limit_per_minute: a.settings.rateLimitPerMinute,
      expires_at: new Date(now.getTime() + a.settings.expiresInDays * 86_400_000).toISOString(),
      created_at: now.toISOString(),
      created_by: a.actorId,
    })
    .select(KEY_VIEW_COLS)
    .single();
  if (error || !data) {
    if (p.created && p.systemUserId) await admin.auth.admin.deleteUser(p.systemUserId).catch(() => undefined);
    throw new IssuanceError(500, "db_error", "Could not issue the token.");
  }
  const row = data as unknown as KeyViewRow;
  await writeAudit(admin, {
    orgId: a.orgId,
    actorId: a.actorId,
    action: a.replacesKeyId ? "api_key.replaced" : "api_key.created",
    entity: "api_keys",
    entityId: row.id,
    meta: {
      kind: p.kind,
      acts_as_role: p.role,
      environment,
      prefix,
      ceiling: row.section_ceiling,
      may_step_up: row.may_step_up,
      replaces_key_id: a.replacesKeyId ?? null,
    },
  });
  const [view] = await toViews(admin, a.orgId, [row]);
  return { token, key: view! };
}

/** Read one token of this org with what Replace needs to copy, or throw 404. */
export async function loadKey(admin: SupabaseClient, orgId: string, keyId: string): Promise<KeyViewRow> {
  const { data, error } = await admin.from("api_keys").select(KEY_VIEW_COLS).eq("org_id", orgId).eq("id", keyId).maybeSingle();
  if (error) throw new IssuanceError(500, "db_error", "Could not read the token.");
  if (!data) throw new IssuanceError(404, "not_found", "No such token.");
  return data as unknown as KeyViewRow;
}

/**
 * Stop a token at `at` (now, or the end of a Replace grace). A token already set to stop sooner keeps
 * its sooner moment; 0683's guard refuses a later one anyway.
 */
export async function revokeToken(
  admin: SupabaseClient,
  a: { orgId: string; actorId: string; keyId: string; reason: string; at?: Date; action?: string },
): Promise<void> {
  const row = await loadKey(admin, a.orgId, a.keyId);
  const at = a.at ?? new Date();
  const status = tokenStatus(row);
  if (status === "revoked" || status === "expired") throw new IssuanceError(409, "already_stopped", "This token has already stopped working.");
  if (row.revoked_at && Date.parse(row.revoked_at) <= at.getTime()) return;
  const { error } = await admin
    .from("api_keys")
    .update({ revoked_at: at.toISOString(), revoked_by: a.actorId, revoked_reason: a.reason })
    .eq("org_id", a.orgId)
    .eq("id", a.keyId);
  if (error) {
    // AK001 before 0683 reaches this database: a scheduled stop could not be brought forward yet.
    if (/AK001|stays revoked/.test(error.message)) {
      throw new IssuanceError(409, "already_scheduled", `This token is already set to stop at ${row.revoked_at}.`);
    }
    throw new IssuanceError(500, "db_error", "Could not revoke the token.");
  }
  forgetApiKey(a.keyId);
  await writeAudit(admin, {
    orgId: a.orgId,
    actorId: a.actorId,
    action: a.action ?? "api_key.revoked",
    entity: "api_keys",
    entityId: a.keyId,
    meta: { reason: a.reason, effective_at: at.toISOString(), prefix: row.key_prefix },
  });
}

// ── reading ──────────────────────────────────────────────────────────────────────────────────────

export const KEY_VIEW_COLS =
  "id, org_id, kind, acts_as_role, membership_id, system_user_id, name, environment, key_prefix, section_ceiling, ip_allowlist, " +
  "may_step_up, rate_limit_per_minute, expires_at, created_at, created_by, last_used_at, last_used_ip, revoked_at, revoked_reason, " +
  "replaces_key_id, memberships(user_id)";

export interface KeyViewRow {
  id: string;
  org_id: string;
  kind: "personal" | "system";
  acts_as_role: string;
  membership_id: string | null;
  system_user_id: string | null;
  name: string;
  environment: "live" | "test";
  key_prefix: string;
  section_ceiling: ApiTokenView["ceiling"];
  ip_allowlist: string[] | null;
  may_step_up: boolean;
  rate_limit_per_minute: number;
  expires_at: string;
  created_at: string;
  created_by: string | null;
  last_used_at: string | null;
  last_used_ip: string | null;
  revoked_at: string | null;
  revoked_reason: string | null;
  replaces_key_id: string | null;
  memberships: { user_id: string } | null;
}

export async function toViews(admin: SupabaseClient, orgId: string, rows: readonly KeyViewRow[]): Promise<ApiTokenView[]> {
  const who = (r: KeyViewRow) => r.system_user_id ?? r.memberships?.user_id ?? null;
  const ids = rows.flatMap((r) => [who(r), r.created_by]).filter((x): x is string => !!x);
  const labels = await memberLabels(admin, orgId, ids);
  const name = (id: string | null) => (id ? (labels.get(id)?.name ?? labels.get(id)?.email ?? null) : null);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    actsAsRole: r.acts_as_role,
    forName: name(who(r)),
    forUserId: r.kind === "personal" ? (r.memberships?.user_id ?? null) : null,
    environment: r.environment,
    prefix: r.key_prefix,
    ceiling: r.section_ceiling ?? {},
    ipAllowlist: r.ip_allowlist ?? [],
    mayStepUp: r.may_step_up,
    rateLimitPerMinute: r.rate_limit_per_minute,
    expiresAt: r.expires_at,
    createdAt: r.created_at,
    createdByName: name(r.created_by),
    lastUsedAt: r.last_used_at,
    lastUsedIp: r.last_used_ip,
    revokedAt: r.revoked_at,
    revokedReason: r.revoked_reason,
    replacesKeyId: r.replaces_key_id,
    status: tokenStatus(r),
  }));
}
