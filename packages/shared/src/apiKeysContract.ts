import { z } from "zod";
import { APP_SECTIONS, type AppSection } from "./auth.js";
import { USER_ROLES } from "./constants.js";
import { recordId } from "./recordId.js";

/**
 * API token issuance and approval — the wire contract (INTEGRATION-API-PLAN D-API17–D-API22, API-2b).
 * The Settings › API access page (API-3) and the API both read these; nothing is restated per app.
 */

/** Sections a token's scope grid offers: every section but `admin`, which no override may touch (D-PERM8). */
export const TOKEN_SCOPE_SECTIONS: readonly AppSection[] = APP_SECTIONS.filter((s) => s !== "admin");

/** Roles a token may act as: every role but `driver` (D-API2). */
export const TOKEN_ROLES = USER_ROLES.filter((r) => r !== "driver");

/** Replace keeps the old token working for one of these (D-API20). */
export const REPLACE_GRACE_HOURS = [0, 24, 168] as const;

export const tokenCeilingSchema = z
  .partialRecord(z.enum(TOKEN_SCOPE_SECTIONS as [AppSection, ...AppSection[]]), z.enum(["none", "view", "manage"]))
  .default({});

/** An IPv4 or IPv6 network in CIDR form, or a bare address (one host). */
const CIDR = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?:\/(?:3[0-2]|[12]?\d))?|[0-9a-fA-F:]*:[0-9a-fA-F:.]*(?:\/(?:12[0-8]|1[01]\d|[1-9]?\d))?)$/;

const tokenName = z.string().trim().min(1, "Give the token a name").max(80);
/** No default here: an edit that does not mention the list must leave it alone, never empty it. */
const ipAllowlist = z.array(z.string().trim().regex(CIDR, "Not an IP address or network")).max(20);

/** A new token's requests per minute unless the admin sets another; the developer portal quotes it (API-5). */
export const API_TOKEN_DEFAULT_RATE_PER_MINUTE = 300;

/** What an admin chooses for a token, beyond who it is for. */
export const tokenSettingsSchema = z.object({
  name: tokenName,
  ceiling: tokenCeilingSchema,
  ipAllowlist: ipAllowlist.default([]),
  rateLimitPerMinute: z.number().int().min(1).max(6000).default(API_TOKEN_DEFAULT_RATE_PER_MINUTE),
  mayStepUp: z.boolean().default(false),
  expiresInDays: z.number().int().min(1).max(365).default(365),
});
export type TokenSettings = z.infer<typeof tokenSettingsSchema>;

/** Who a token is for: a member of the org (personal), or a partner system (D-API22). */
export const tokenForSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("personal"), userId: recordId("Choose a member") }),
  z.object({
    kind: z.literal("system"),
    partnerName: z.string().trim().min(1, "Name the company or system").max(80),
    role: z.enum(TOKEN_ROLES as [string, ...string[]]),
  }),
]);
export type TokenFor = z.infer<typeof tokenForSchema>;

export const createTokenSchema = z.object({ for: tokenForSchema, settings: tokenSettingsSchema });
export type CreateTokenRequest = z.infer<typeof createTokenSchema>;

/** What may change on a live token without issuing a new one. */
export const updateTokenSchema = z
  .object({
    name: tokenName.optional(),
    ceiling: tokenCeilingSchema.removeDefault().optional(),
    ipAllowlist: ipAllowlist.optional(),
    rateLimitPerMinute: z.number().int().min(1).max(6000).optional(),
    mayStepUp: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to change");
export type UpdateTokenRequest = z.infer<typeof updateTokenSchema>;

export const revokeTokenSchema = z.object({ reason: z.string().trim().min(3, "Say why").max(300) });

export const replaceTokenSchema = z.object({
  graceHours: z.union(REPLACE_GRACE_HOURS.map((h) => z.literal(h)) as [z.ZodLiteral<0>, z.ZodLiteral<24>, z.ZodLiteral<168>]),
  expiresInDays: z.number().int().min(1).max(365).default(365),
});

/** A member asks for a token (D-API19). */
export const tokenRequestSchema = z.object({
  integrationName: tokenName,
  forCompany: z.string().trim().min(1).max(120).nullable().default(null),
  purpose: z.string().trim().min(10, "Say what the integration will do (at least 10 characters)").max(2000),
  role: z.enum(TOKEN_ROLES as [string, ...string[]]),
  ceiling: tokenCeilingSchema,
});
export type TokenRequestBody = z.infer<typeof tokenRequestSchema>;

/** The admin's answer: approve with the token they chose (which may differ from the ask), or decline. */
export const approveTokenRequestSchema = createTokenSchema;
export const declineTokenRequestSchema = z.object({ reason: z.string().trim().min(3, "Say why").max(1000) });

/**
 * `GET /api/api-keys/access?role=…[&userId=…]` — what the scope grid may tick (D-API18): the role's
 * reach in this org, or one member's (their own per-person answers included) for a personal token.
 */
export const tokenAccessQuerySchema = z.object({
  role: z.enum(TOKEN_ROLES as [string, ...string[]]),
  userId: recordId("Not a member id").optional(),
});

export interface TokenAccessView {
  role: string;
  /** Every section of `TOKEN_SCOPE_SECTIONS`, at the most a token for this role (or member) may reach. */
  access: Partial<Record<AppSection, "none" | "view" | "manage">>;
}

// ── responses ────────────────────────────────────────────────────────────────────────────────────

export type TokenStatus = "active" | "ending" | "revoked" | "expired" | "orphaned";

export interface ApiTokenView {
  id: string;
  name: string;
  kind: "personal" | "system";
  actsAsRole: string;
  /** The person's name for a personal token; the partner's for a system one. */
  forName: string | null;
  /** The member a personal token belongs to — the scope grid reads their own reach (D-API18). Null for a system token. */
  forUserId: string | null;
  environment: "live" | "test";
  prefix: string;
  ceiling: Partial<Record<AppSection, "none" | "view" | "manage">>;
  ipAllowlist: string[];
  mayStepUp: boolean;
  rateLimitPerMinute: number;
  expiresAt: string;
  createdAt: string;
  createdByName: string | null;
  lastUsedAt: string | null;
  lastUsedIp: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  replacesKeyId: string | null;
  status: TokenStatus;
}

export interface IssuedToken {
  /** The token itself. Shown once; never stored, never sent again. */
  token: string;
  key: ApiTokenView;
}

export interface TokenRequestView {
  id: string;
  requestedBy: string | null;
  requestedByName: string | null;
  integrationName: string;
  forCompany: string | null;
  purpose: string;
  role: string;
  ceiling: Partial<Record<AppSection, "none" | "view" | "manage">>;
  environment: "live" | "test";
  status: "pending" | "approved" | "declined" | "withdrawn";
  decidedByName: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  apiKeyId: string | null;
  createdAt: string;
}

export interface TokenUsageDay {
  apiKeyId: string;
  day: string;
  calls: number;
  ok: number;
  unauthorized: number;
  forbidden: number;
  rateLimited: number;
}

/** A token's state at `now`, from its own columns — one rule for the list, the detail and the API. */
export function tokenStatus(
  row: { revoked_at: string | null; expires_at: string; kind: string; membership_id: string | null; system_user_id: string | null },
  now: number = Date.now(),
): TokenStatus {
  if (row.revoked_at && Date.parse(row.revoked_at) <= now) return "revoked";
  if (Date.parse(row.expires_at) <= now) return "expired";
  if (row.kind === "personal" ? !row.membership_id : !row.system_user_id && !row.membership_id) return "orphaned";
  if (row.revoked_at) return "ending";
  return "active";
}
