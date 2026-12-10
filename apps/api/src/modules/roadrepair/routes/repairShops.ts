import { Router } from "express";
import { recordId, shopAdoptRequestSchema, shopClaimsRequestSchema, type ShopAdoptRequest, type ShopClaimsRequest } from "@silvicom/shared";
import { requireAnySection, requireAuth, requireOrg } from "../../../middleware/auth.js";
import { requireModule } from "../../../middleware/requireModule.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { adoptOverturePlace, recordShopClaims } from "../shopClaims.js";

/**
 * `/api/repair-shops` — what a person learned about a shop on a call (REPAIR-SEARCH-PLAN §7.4; audit ruling Q3,
 * 2026-12-09: the door and route first, the call card's screen later). Same gate as the breakdown case it serves
 * (`routes/breakdowns.ts`, D-IRS6): `manage` on Dispatch OR Maintenance, behind the `roadrepair` module switch, so it
 * ships dark. The audit names the claims, never the note (free text).
 *
 * `POST /adopt` comes first because a claim names a `repair_shops` id: a place found only on the open map is adopted
 * into the org's list (0763), and its answer's `id` is what `/:id/claims` and the breakdown's chosen shop take.
 */
export function repairShopsRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireModule("roadrepair"));
  const canAct = requireAnySection(["dispatch", "manage"], ["maintenance", "manage"]);

  router.post(
    "/adopt",
    canAct,
    validateBody(shopAdoptRequestSchema),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const { overtureId } = res.locals.body as ShopAdoptRequest;
      const r = await adoptOverturePlace(admin, orgId, req.auth!.userId, overtureId);
      if (!r.ok) {
        res.status(r.status).json(apiError(r.code, r.message));
        return;
      }
      // Only a new row is an act; answering an already-adopted place changes nothing, so it writes no audit.
      if (r.created) {
        await writeAudit(admin, {
          orgId, actorId: req.auth!.userId, action: "roadrepair.overture_place_adopted", entity: "repair_shops", entityId: r.id,
          meta: { overtureId },
        });
      }
      res.status(r.created ? 201 : 200).json({ id: r.id, created: r.created });
    }),
  );

  router.post(
    "/:id/claims",
    canAct,
    validateBody(shopClaimsRequestSchema),
    asyncHandler(async (req, res) => {
      const id = String(req.params.id ?? "");
      if (!recordId().safeParse(id).success) {
        res.status(404).json(apiError("not_found", "Repair shop not found"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const body = res.locals.body as ShopClaimsRequest;
      const r = await recordShopClaims(admin, orgId, req.auth!.userId, id, body);
      if (!r.ok) {
        res.status(r.status).json(apiError(r.code, r.message));
        return;
      }
      await writeAudit(admin, {
        orgId, actorId: req.auth!.userId, action: "roadrepair.shop_claims_recorded", entity: "repair_shops", entityId: id,
        meta: { source: body.source, claims: body.claims.map((c) => (c.chip ? `${c.claim}:${c.chip}=${c.value}` : `${c.claim}=${c.value}`)) },
      });
      res.status(201).json({ written: r.written });
    }),
  );

  return router;
}
