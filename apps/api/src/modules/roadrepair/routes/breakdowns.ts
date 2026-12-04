import { Router } from "express";
import {
  breakdownActRequestSchema,
  breakdownListQuerySchema,
  breakdownOpenRequestSchema,
  recordId,
  type BreakdownActRequest,
  type BreakdownOpenRequest,
} from "@silvicom/shared";
import { requireAnySection, requireAuth, requireOrg } from "../../../middleware/auth.js";
import { requireModule } from "../../../middleware/requireModule.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { actOnBreakdown, isBreakdownFailure, listBreakdowns, openBreakdown, readBreakdown } from "../breakdowns.js";

/**
 * `/api/breakdowns` — the breakdown case's office routes (REPAIR-SEARCH-PLAN RS5b; D-IRS2, D-IRS6).
 *
 * ── WHO ──────────────────────────────────────────────────────────────────────────────────────────
 * D-IRS6: two screens (`dispatch.breakdowns`, `maintenance.breakdowns`) over one list, so reading needs `view` on
 * Dispatch OR Maintenance and acting needs `manage` on either. These endpoints serve BOTH screens, which is why they
 * are gated by section and not by surface: `requireSurface`'s own rule (D-SURF5) is that an endpoint two screens use
 * never takes a screen's gate, because denying one screen must not break the other. Q-IRS12's default (admin, fleet
 * manager, dispatcher; a technician only when the Permissions page grants it) is therefore the SCREENS' default —
 * the surfaces' `startsOnFor`, set when the pages are built — and not a role list here, which would be a permission
 * no org's matrix could reach (`routeGateLedger.test.ts`).
 *
 * ── MODULE ───────────────────────────────────────────────────────────────────────────────────────
 * `roadrepair` is off by default (plan §9.4): until the platform console turns it on, every route answers
 * `module_disabled`, so this ships dark.
 *
 * The audit carries the act and the case, never the payload: a note or a problem description is free text.
 */
export function breakdownsRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireModule("roadrepair"));
  const canView = requireAnySection(["dispatch", "view"], ["maintenance", "view"]);
  const canAct = requireAnySection(["dispatch", "manage"], ["maintenance", "manage"]);
  const badId = (id: string) => !recordId().safeParse(id).success;

  router.get(
    "/",
    canView,
    asyncHandler(async (req, res) => {
      const q = breakdownListQuerySchema.safeParse(req.query);
      if (!q.success) {
        res.status(400).json(apiError("bad_query", "state is open, closed or all"));
        return;
      }
      res.json({ breakdowns: await listBreakdowns(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!, q.data) });
    }),
  );

  router.get(
    "/:id",
    canView,
    asyncHandler(async (req, res) => {
      const id = String(req.params.id ?? "");
      const found = badId(id) ? null : await readBreakdown(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!, id);
      if (!found) {
        res.status(404).json(apiError("not_found", "Breakdown not found"));
        return;
      }
      res.json(found);
    }),
  );

  router.post(
    "/",
    canAct,
    validateBody(breakdownOpenRequestSchema),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const r = await openBreakdown(admin, orgId, req.auth!.userId, res.locals.body as BreakdownOpenRequest);
      if (isBreakdownFailure(r)) {
        res.status(r.status).json(apiError(r.code, r.message));
        return;
      }
      if (r.created) {
        const body = res.locals.body as BreakdownOpenRequest;
        await writeAudit(admin, {
          orgId, actorId: req.auth!.userId, action: "roadrepair.breakdown_opened",
          entity: "breakdowns", entityId: r.id, meta: { unitKind: body.unit_kind, openedFrom: body.opened_from },
        });
      }
      // 200 when the unit already had an open case: the caller lands on it, as the database intends.
      res.status(r.created ? 201 : 200).json(r);
    }),
  );

  router.post(
    "/:id/acts",
    canAct,
    validateBody(breakdownActRequestSchema),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id ?? "");
      if (badId(id)) {
        res.status(404).json(apiError("not_found", "Breakdown not found"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const act = res.locals.body as BreakdownActRequest;
      const r = await actOnBreakdown(admin, orgId, req.auth!.userId, id, act);
      if (isBreakdownFailure(r)) {
        res.status(r.status).json(apiError(r.code, r.message));
        return;
      }
      await writeAudit(admin, {
        orgId, actorId: req.auth!.userId, action: "roadrepair.breakdown_acted",
        entity: "breakdowns", entityId: id, meta: { action: act.action, status: r.status, version: r.version },
      });
      res.json(r);
    }),
  );

  return router;
}
