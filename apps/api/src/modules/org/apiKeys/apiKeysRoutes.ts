import { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import {
  OFFICE_ROLES,
  TOKEN_SCOPE_SECTIONS,
  createTokenSchema,
  isAdmin,
  recordId,
  replaceTokenSchema,
  revokeTokenSchema,
  tokenAccessQuerySchema,
  tokenStatus,
  updateTokenSchema,
  type CreateTokenRequest,
  type TokenAccessView,
  type TokenUsageDay,
  type UserRole,
  type UpdateTokenRequest,
} from "@silvicom/shared";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { writeAudit } from "../../../lib/audit.js";
import { requireAdminOnly, requireAuth, requireOrg, requireRole } from "../../../middleware/auth.js";
import { requireFreshAuth } from "../../../middleware/requireFreshAuth.js";
import { requireModule } from "../../../middleware/requireModule.js";
import { forgetApiKey, uncappedAccess } from "./apiKeyPrincipal.js";
import { KEY_VIEW_COLS, issueToken, loadKey, revokeToken, sendIssuanceError, toViews, type KeyViewRow } from "./apiKeyIssuance.js";
import { apiKeyRequestsRoutes } from "./apiKeyRequestsRoutes.js";

/**
 * Settings › API access — the API behind it (INTEGRATION-API-PLAN D-API4, D-API19, D-API20; API-2b).
 * Mounted at `/api/api-keys`.
 *
 * Gates, in order, on every route:
 *   requireAuth → requireOrg → refuseApiTokens → requireModule("api_access")
 * then per route: `requireAdminOnly("api.tokens")`, with `requireFreshAuth()` on every write. Two exceptions,
 * both in `apiKeyRequestsRoutes.ts`: an office member may ASK for a token and see or withdraw their
 * own asks.
 *
 * `refuseApiTokens` (D-API2): a token never manages tokens — a leaked one must not mint its successor
 * or widen itself. A full-access admin token would pass `requireAdminOnly("api.tokens")`, so the refusal is
 * explicit and comes first.
 */
export function refuseApiTokens(req: Request, res: Response, next: NextFunction): void {
  if (req.apiKey) {
    res.status(403).json(apiError("token_not_allowed", "API tokens cannot manage API tokens. Sign in as an administrator."));
    return;
  }
  next();
}

const idParam = recordId("Not a token id");
const usageQuery = z.object({ days: z.coerce.number().int().min(1).max(400).default(30) });

export function apiKeysRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, refuseApiTokens, requireModule("api_access"));

  // Requests first: `/requests` must not be read as a token id by `/:id` below.
  router.use("/requests", apiKeyRequestsRoutes());

  /** Every token of this org, newest first, with who it is for and its state now. */
  router.get(
    "/",
    requireAdminOnly("api.tokens"),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const { data, error } = await admin.from("api_keys").select(KEY_VIEW_COLS).eq("org_id", orgId).order("created_at", { ascending: false });
      if (error) {
        res.status(500).json(apiError("db_error", "Could not load API tokens"));
        return;
      }
      res.json({ tokens: await toViews(admin, orgId, (data ?? []) as unknown as KeyViewRow[]) });
    }),
  );

  /** Calls and refusals per token per day, for the Activity tab (D-API20). */
  router.get(
    "/usage",
    requireAdminOnly("api.tokens"),
    asyncHandler(async (req, res) => {
      const q = usageQuery.safeParse(req.query);
      if (!q.success) {
        res.status(400).json(apiError("invalid_request", "days must be 1–400"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const since = new Date(Date.now() - (q.data.days - 1) * 86_400_000).toISOString().slice(0, 10);
      const { data, error } = await admin
        .from("api_key_usage_daily")
        .select("api_key_id, day, calls, ok, unauthorized, forbidden, rate_limited")
        .eq("org_id", req.auth!.orgId!)
        .gte("day", since)
        .order("day", { ascending: false });
      if (error) {
        res.status(500).json(apiError("db_error", "Could not load API usage"));
        return;
      }
      const usage: TokenUsageDay[] = ((data ?? []) as Array<Record<string, number | string>>).map((r) => ({
        apiKeyId: r.api_key_id as string,
        day: r.day as string,
        calls: r.calls as number,
        ok: r.ok as number,
        unauthorized: r.unauthorized as number,
        forbidden: r.forbidden as number,
        rateLimited: r.rate_limited as number,
      }));
      res.json({ usage });
    }),
  );

  /**
   * The scope grid's ceiling (D-API18): what a token acting as `role` may reach at most, by the same rule
   * the token is held to. Any office member may ask for a ROLE — the request form needs it, and a role's
   * reach is what the Permissions page already shows its admin. Only an admin may ask about one PERSON
   * (`userId`), whose per-person answers are theirs.
   */
  router.get(
    "/access",
    requireRole(...OFFICE_ROLES),
    asyncHandler(async (req, res) => {
      const q = tokenAccessQuerySchema.safeParse(req.query);
      if (!q.success) {
        res.status(400).json(apiError("invalid_request", "Choose a role"));
        return;
      }
      if (q.data.userId && !isAdmin(req.auth!.role)) {
        res.status(403).json(apiError("forbidden", "Only an administrator can see one member's access"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const role = q.data.role as UserRole;
      const access = await uncappedAccess(admin, orgId, role, q.data.userId ?? null, TOKEN_SCOPE_SECTIONS);
      if (!access) {
        res.status(500).json(apiError("db_error", "Could not read this role's access"));
        return;
      }
      res.json({ role, access } satisfies TokenAccessView);
    }),
  );

  /** Create and approve a token in one act (D-API19 path 1). The response is the only time the token is shown. */
  router.post(
    "/",
    requireAdminOnly("api.tokens"),
    requireFreshAuth(),
    validateBody(createTokenSchema),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const body = res.locals.body as CreateTokenRequest;
      try {
        const issued = await issueToken(admin, { orgId: req.auth!.orgId!, actorId: req.auth!.userId, who: body.for, settings: body.settings });
        res.status(201).json(issued);
      } catch (e) {
        sendIssuanceError(res, e);
      }
    }),
  );

  /** Change a live token's name, scopes, address list, limit or confirmed-actions permission. */
  router.patch(
    "/:id",
    requireAdminOnly("api.tokens"),
    requireFreshAuth(),
    validateBody(updateTokenSchema),
    asyncHandler(async (req, res) => {
      const id = idParam.safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json(apiError("invalid_request", "Not a token id"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const body = res.locals.body as UpdateTokenRequest;
      try {
        const before = await loadKey(admin, orgId, id.data);
        if (tokenStatus(before) === "revoked" || tokenStatus(before) === "expired") {
          res.status(409).json(apiError("already_stopped", "This token has stopped working; issue a new one."));
          return;
        }
        const patch: Record<string, unknown> = {};
        if (body.name !== undefined) patch.name = body.name;
        if (body.ceiling !== undefined) patch.section_ceiling = body.ceiling;
        if (body.ipAllowlist !== undefined) patch.ip_allowlist = body.ipAllowlist;
        if (body.rateLimitPerMinute !== undefined) patch.rate_limit_per_minute = body.rateLimitPerMinute;
        if (body.mayStepUp !== undefined) patch.may_step_up = body.mayStepUp;
        const { data, error } = await admin.from("api_keys").update(patch).eq("org_id", orgId).eq("id", id.data).select(KEY_VIEW_COLS).single();
        if (error || !data) {
          res.status(500).json(apiError("db_error", "Could not change the token"));
          return;
        }
        forgetApiKey(id.data);
        await writeAudit(admin, {
          orgId,
          actorId: req.auth!.userId,
          action: "api_key.updated",
          entity: "api_keys",
          entityId: id.data,
          meta: {
            changed: Object.keys(patch),
            from: Object.fromEntries(Object.keys(patch).map((k) => [k, (before as unknown as Record<string, unknown>)[k]])),
            to: patch,
          },
        });
        const [view] = await toViews(admin, orgId, [data as unknown as KeyViewRow]);
        res.json({ key: view });
      } catch (e) {
        sendIssuanceError(res, e);
      }
    }),
  );

  /** Stop a token now (or bring a scheduled stop forward). */
  router.post(
    "/:id/revoke",
    requireAdminOnly("api.tokens"),
    requireFreshAuth(),
    validateBody(revokeTokenSchema),
    asyncHandler(async (req, res) => {
      const id = idParam.safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json(apiError("invalid_request", "Not a token id"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      try {
        await revokeToken(admin, { orgId: req.auth!.orgId!, actorId: req.auth!.userId, keyId: id.data, reason: (res.locals.body as { reason: string }).reason });
        const [view] = await toViews(admin, req.auth!.orgId!, [await loadKey(admin, req.auth!.orgId!, id.data)]);
        res.json({ key: view });
      } catch (e) {
        sendIssuanceError(res, e);
      }
    }),
  );

  /**
   * Replace (D-API20): a new token with the same principal, role and settings; the old one keeps
   * working for the grace the admin chose (0, 24 h, 7 days), then stops. Samsara's advice — create,
   * move the integration, then delete — built into one act.
   */
  router.post(
    "/:id/replace",
    requireAdminOnly("api.tokens"),
    requireFreshAuth(),
    validateBody(replaceTokenSchema),
    asyncHandler(replaceHandler),
  );

  return router;
}

/** Replace (D-API20): the successor is issued first, then the old token is set to stop after the grace. */
async function replaceHandler(req: Request, res: Response): Promise<void> {
  const id = idParam.safeParse(req.params.id);
  if (!id.success) {
    res.status(400).json(apiError("invalid_request", "Not a token id"));
    return;
  }
  const admin = getSupabaseAdmin(getAppLocals(req).env);
  const orgId = req.auth!.orgId!;
  const actorId = req.auth!.userId;
  const body = res.locals.body as { graceHours: number; expiresInDays: number };
  try {
    const old = await loadKey(admin, orgId, id.data);
    const status = tokenStatus(old);
    if (status !== "active" && status !== "ending") {
      res.status(409).json(apiError("already_stopped", "Only a working token can be replaced; issue a new one."));
      return;
    }
    const issued = await issueToken(admin, {
      orgId,
      actorId,
      // Unused with `reuse` (the principal is the old token's); kept for the audit row's shape.
      who: old.kind === "system" ? { kind: "system", partnerName: old.name, role: old.acts_as_role } : { kind: "personal", userId: old.memberships?.user_id ?? "" },
      settings: {
        name: old.name,
        ceiling: old.section_ceiling ?? {},
        ipAllowlist: old.ip_allowlist ?? [],
        rateLimitPerMinute: old.rate_limit_per_minute,
        mayStepUp: old.may_step_up,
        expiresInDays: body.expiresInDays,
      },
      replacesKeyId: old.id,
      reuse: { kind: old.kind, membershipId: old.membership_id, systemUserId: old.system_user_id, role: old.acts_as_role },
    });
    await revokeToken(admin, {
      orgId,
      actorId,
      keyId: old.id,
      reason: `Replaced by ${issued.key.prefix}…`,
      at: new Date(Date.now() + body.graceHours * 3_600_000),
      action: "api_key.replacement_scheduled",
    });
    res.status(201).json(issued);
  } catch (e) {
    sendIssuanceError(res, e);
  }
}
