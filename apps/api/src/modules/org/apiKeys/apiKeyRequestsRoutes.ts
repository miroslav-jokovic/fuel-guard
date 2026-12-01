import { Router } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  OFFICE_ROLES,
  approveTokenRequestSchema,
  declineTokenRequestSchema,
  isAdmin,
  recordId,
  tokenRequestSchema,
  type CreateTokenRequest,
  type TokenRequestBody,
  type TokenRequestView,
} from "@silvicom/shared";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { writeAudit } from "../../../lib/audit.js";
import { memberLabels } from "../../../lib/memberLabels.js";
import { apiKeyEnvironmentHere } from "../../../lib/apiKey.js";
import { requireAdminOnly, requireRole } from "../../../middleware/auth.js";
import { requireFreshAuth } from "../../../middleware/requireFreshAuth.js";
import { issueToken, revokeToken, sendIssuanceError } from "./apiKeyIssuance.js";

/**
 * Asking for an API token, and answering (INTEGRATION-API-PLAN D-API19; `api_key_requests`, 0680).
 * Mounted under `/api/api-keys/requests`, behind that router's auth, org, token refusal and
 * `api_access` gates.
 *
 * Any office member may ask, and sees and may withdraw their own asks. Only an admin sees every ask
 * and decides, under step-up. A decision is final (AK002): approving creates the token — revealed
 * once, to the admin, who hands it over; it never travels by email — and points the request at it.
 */

const REQ_COLS =
  "id, requested_by, contact_name, contact_email, integration_name, for_company, purpose, requested_role, requested_ceiling, " +
  "environment, status, decided_by, decided_at, decision_reason, api_key_id, created_at";

interface RequestRow {
  id: string;
  requested_by: string | null;
  contact_name: string | null;
  contact_email: string | null;
  integration_name: string;
  for_company: string | null;
  purpose: string;
  requested_role: string;
  requested_ceiling: TokenRequestView["ceiling"];
  environment: "live" | "test";
  status: TokenRequestView["status"];
  decided_by: string | null;
  decided_at: string | null;
  decision_reason: string | null;
  api_key_id: string | null;
  created_at: string;
}

async function toRequestViews(admin: SupabaseClient, orgId: string, rows: RequestRow[]): Promise<TokenRequestView[]> {
  const labels = await memberLabels(admin, orgId, rows.flatMap((r) => [r.requested_by, r.decided_by]).filter((x): x is string => !!x));
  const name = (id: string | null) => (id ? (labels.get(id)?.name ?? labels.get(id)?.email ?? null) : null);
  return rows.map((r) => ({
    id: r.id,
    requestedBy: r.requested_by,
    requestedByName: name(r.requested_by) ?? r.contact_name ?? r.contact_email,
    integrationName: r.integration_name,
    forCompany: r.for_company,
    purpose: r.purpose,
    role: r.requested_role,
    ceiling: r.requested_ceiling ?? {},
    environment: r.environment,
    status: r.status,
    decidedByName: name(r.decided_by),
    decidedAt: r.decided_at,
    decisionReason: r.decision_reason,
    apiKeyId: r.api_key_id,
    createdAt: r.created_at,
  }));
}

const idParam = recordId("Not a request id");

async function loadRequest(admin: SupabaseClient, orgId: string, id: string): Promise<RequestRow | null | "error"> {
  const { data, error } = await admin.from("api_key_requests").select(REQ_COLS).eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) return "error";
  return (data as unknown as RequestRow | null) ?? null;
}

export function apiKeyRequestsRoutes(): Router {
  const router = Router();

  /** An admin sees every ask; anyone else, their own. Pending first, newest first. */
  router.get(
    "/",
    requireRole(...OFFICE_ROLES),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      let q = admin.from("api_key_requests").select(REQ_COLS).eq("org_id", orgId);
      if (!isAdmin(req.auth!.role)) q = q.eq("requested_by", req.auth!.userId);
      const { data, error } = await q.order("created_at", { ascending: false });
      if (error) {
        res.status(500).json(apiError("db_error", "Could not load API access requests"));
        return;
      }
      const rows = (data ?? []) as unknown as RequestRow[];
      rows.sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending"));
      res.json({ requests: await toRequestViews(admin, orgId, rows) });
    }),
  );

  /** Ask for a token. */
  router.post(
    "/",
    requireRole(...OFFICE_ROLES),
    validateBody(tokenRequestSchema),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const b = res.locals.body as TokenRequestBody;
      const { data, error } = await admin
        .from("api_key_requests")
        .insert({
          org_id: orgId,
          requested_by: req.auth!.userId,
          integration_name: b.integrationName,
          for_company: b.forCompany,
          purpose: b.purpose,
          requested_role: b.role,
          requested_ceiling: b.ceiling,
          environment: apiKeyEnvironmentHere(),
        })
        .select(REQ_COLS)
        .single();
      if (error || !data) {
        res.status(500).json(apiError("db_error", "Could not send the request"));
        return;
      }
      const row = data as unknown as RequestRow;
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "api_key_request.created",
        entity: "api_key_requests",
        entityId: row.id,
        meta: { integration: b.integrationName, for_company: b.forCompany, role: b.role },
      });
      res.status(201).json({ request: (await toRequestViews(admin, orgId, [row]))[0] });
    }),
  );

  /** The asker withdraws their own pending ask. */
  router.post(
    "/:id/withdraw",
    requireRole(...OFFICE_ROLES),
    asyncHandler(async (req, res) => {
      const id = idParam.safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json(apiError("invalid_request", "Not a request id"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const { data, error } = await admin
        .from("api_key_requests")
        .update({ status: "withdrawn", decided_at: new Date().toISOString(), decided_by: req.auth!.userId })
        .eq("org_id", orgId)
        .eq("id", id.data)
        .eq("requested_by", req.auth!.userId)
        .eq("status", "pending")
        .select("id");
      if (error) {
        res.status(500).json(apiError("db_error", "Could not withdraw the request"));
        return;
      }
      if (!data || data.length === 0) {
        res.status(409).json(apiError("not_pending", "Only your own pending request can be withdrawn."));
        return;
      }
      await writeAudit(admin, { orgId, actorId: req.auth!.userId, action: "api_key_request.withdrawn", entity: "api_key_requests", entityId: id.data });
      res.json({ ok: true });
    }),
  );

  /**
   * Approve: the admin's chosen token (which may differ from the ask) is issued, then the request is
   * decided against it. If another admin decided it in between, the token just made is revoked at once
   * and the answer is 409 — never two tokens for one ask.
   */
  router.post(
    "/:id/approve",
    requireAdminOnly("api.tokens"),
    requireFreshAuth(),
    validateBody(approveTokenRequestSchema),
    asyncHandler(async (req, res) => {
      const id = idParam.safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json(apiError("invalid_request", "Not a request id"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const actorId = req.auth!.userId;
      const reqRow = await loadRequest(admin, orgId, id.data);
      if (reqRow === "error") {
        res.status(500).json(apiError("db_error", "Could not read the request"));
        return;
      }
      if (!reqRow) {
        res.status(404).json(apiError("not_found", "No such request"));
        return;
      }
      if (reqRow.status !== "pending") {
        res.status(409).json(apiError("not_pending", "This request was already decided."));
        return;
      }
      const body = res.locals.body as CreateTokenRequest;
      try {
        const issued = await issueToken(admin, { orgId, actorId, who: body.for, settings: body.settings });
        const { data, error } = await admin
          .from("api_key_requests")
          .update({ status: "approved", decided_by: actorId, decided_at: new Date().toISOString(), api_key_id: issued.key.id })
          .eq("org_id", orgId)
          .eq("id", id.data)
          .eq("status", "pending")
          .select("id");
        if (error || !data || data.length === 0) {
          await revokeToken(admin, { orgId, actorId, keyId: issued.key.id, reason: "The request it answered was decided by someone else." });
          res.status(409).json(apiError("not_pending", "This request was decided by someone else while you were approving it."));
          return;
        }
        await writeAudit(admin, {
          orgId,
          actorId,
          action: "api_key_request.approved",
          entity: "api_key_requests",
          entityId: id.data,
          meta: { api_key_id: issued.key.id, asked_role: reqRow.requested_role, given_role: issued.key.actsAsRole, asked_ceiling: reqRow.requested_ceiling, given_ceiling: issued.key.ceiling },
        });
        res.status(201).json(issued);
      } catch (e) {
        sendIssuanceError(res, e);
      }
    }),
  );

  /** Decline, with the reason the asker will read. */
  router.post(
    "/:id/decline",
    requireAdminOnly("api.tokens"),
    requireFreshAuth(),
    validateBody(declineTokenRequestSchema),
    asyncHandler(async (req, res) => {
      const id = idParam.safeParse(req.params.id);
      if (!id.success) {
        res.status(400).json(apiError("invalid_request", "Not a request id"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const reason = (res.locals.body as { reason: string }).reason;
      const { data, error } = await admin
        .from("api_key_requests")
        .update({ status: "declined", decided_by: req.auth!.userId, decided_at: new Date().toISOString(), decision_reason: reason })
        .eq("org_id", orgId)
        .eq("id", id.data)
        .eq("status", "pending")
        .select("id");
      if (error) {
        res.status(500).json(apiError("db_error", "Could not decline the request"));
        return;
      }
      if (!data || data.length === 0) {
        res.status(409).json(apiError("not_pending", "This request was already decided."));
        return;
      }
      await writeAudit(admin, { orgId, actorId: req.auth!.userId, action: "api_key_request.declined", entity: "api_key_requests", entityId: id.data, meta: { reason } });
      res.json({ ok: true });
    }),
  );

  return router;
}
