import { Router, type Request, type Response } from "express";
import {
  breakdownActionSchema,
  callerCanManage,
  openBreakdownSchema,
  recordId,
  shopEditSchema,
  type BreakdownAction,
  type OpenBreakdownInput,
  type ShopEdit,
} from "@silvicom/shared";
import { requireAnySection, requireAuth, requireOrg } from "../../../middleware/auth.js";
import { requireModule } from "../../../middleware/requireModule.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { getEquipmentIdentities } from "../../roster/index.js";
import { actOnBreakdown, listBreakdowns, openBreakdown, readBreakdown, type BreakdownListFilter, type UnitNumbers } from "../breakdowns.js";
import { locateUnit } from "../locateUnit.js";
import { editShop } from "../shopEdits.js";

/**
 * `/api/breakdowns` (REPAIR-SEARCH-PLAN.md RS5b, D-IRS2, D-IRS6).
 *
 * ── WHO ─────────────────────────────────────────────────────────────────────────────────────────────
 * Breakdowns serve TWO sections: a dispatcher (dispatch) and the fleet/maintenance manager (maintenance)
 * both open and work them, so READING needs view on either and ACTING needs manage on either — answered
 * from the section matrix, never a role list (`callerCanManage`). The module switch comes first: with
 * `roadrepair` off, every route answers as if it were not there (`requireModule`), which is how the
 * shadow and pilot run on one carrier (plan §9.4). The two screen surfaces, and the owner's default of
 * admin, fleet manager and dispatcher (Q-IRS12), arrive with the screens in RS7 — a surface must name a
 * real route (`lint:surfaces`) — and narrow this further then; they never widen it.
 *
 * ── AUDIT ───────────────────────────────────────────────────────────────────────────────────────────
 * Every act on a case is a `breakdown_events` row with its person, append-only (0675) — the follow-up
 * desk's model (`follow_up_actions`). Shop edits are configuration and go through `writeAudit`.
 */

export const BREAKDOWN_SECTIONS = ["dispatch", "maintenance"] as const;

/** May this caller change breakdowns — manage on either section. */
export function canActOnBreakdowns(req: Request): boolean {
  const role = req.auth?.role ?? null;
  const sections = req.auth?.sections ?? null;
  return BREAKDOWN_SECTIONS.some((s) => callerCanManage(role, s, sections));
}

/** The act's payload as 0675's `act_on_breakdown` reads it (snake_case, no `action`/`version`). */
function payloadOf(body: BreakdownAction): Record<string, unknown> {
  switch (body.action) {
    case "located":
      return { lat: body.lat, lng: body.lng, source: "manual", at: new Date().toISOString() };
    case "described":
      return {
        chips: body.chips,
        note: body.note ?? null,
        can_move: body.canMove ?? null,
        loaded: body.loaded ?? null,
        hazmat: body.hazmat ?? null,
        reefer_running: body.reeferRunning ?? null,
      };
    case "called":
      return { shop_id: body.shopId, result: body.result };
    case "chosen":
      return { shop_id: body.shopId };
    case "sent_to_driver":
      return { channel: body.channel };
    case "linked_work_order":
      return { work_order_id: body.workOrderId };
    case "note":
      return { note: body.note };
    case "closed":
      return { reason: body.reason };
  }
}

export function breakdownsRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireModule("roadrepair"), requireAnySection(["dispatch", "view"], ["maintenance", "view"]));
  const adminOf = (req: Request) => getSupabaseAdmin(getAppLocals(req).env);

  const unitNumbersFor = (req: Request): UnitNumbers => async (kind, ids) => {
    const found = await getEquipmentIdentities(adminOf(req), req.auth!.orgId!, kind === "truck" ? "tractor" : "trailer", ids);
    const out = new Map<string, string>();
    if (found instanceof Map) for (const [id, e] of found) out.set(id, e.unitNumber);
    return out;
  };

  const refuseUnlessActor = (req: Request, res: Response): boolean => {
    if (canActOnBreakdowns(req)) return false;
    res.status(403).json(apiError("forbidden", "You can read breakdowns but not change them."));
    return true;
  };

  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const filter = (["open", "closed", "all"] as const).includes(req.query.show as BreakdownListFilter) ? (req.query.show as BreakdownListFilter) : "open";
      const page = Math.max(1, Number.parseInt(String(req.query.page ?? "1"), 10) || 1);
      res.json(await listBreakdowns(adminOf(req), req.auth!.orgId!, filter, page, unitNumbersFor(req)));
    }),
  );

  router.get(
    "/:id",
    asyncHandler(async (req, res) => {
      const id = recordId().safeParse(req.params.id);
      const detail = id.success ? await readBreakdown(adminOf(req), req.auth!.orgId!, id.data, unitNumbersFor(req)) : null;
      if (!detail) {
        res.status(404).json(apiError("not_found", "That breakdown does not exist."));
        return;
      }
      res.json(detail);
    }),
  );

  /** Open a case, or land on the unit's open one — and place it from Samsara when it has no location yet. */
  router.post(
    "/",
    validateBody(openBreakdownSchema),
    asyncHandler(async (req, res) => {
      if (refuseUnlessActor(req, res)) return;
      const admin = adminOf(req);
      const orgId = req.auth!.orgId!;
      const input = res.locals.body as OpenBreakdownInput;
      const opened = await openBreakdown(admin, orgId, req.auth!.userId, input);
      if (!opened.ok) {
        res.status(opened.status).json(apiError(opened.code, opened.message));
        return;
      }
      let detail = await readBreakdown(admin, orgId, opened.data.id, unitNumbersFor(req));
      if (detail && !detail.origin) {
        // A failed position read leaves the case unplaced, never unopened: the screen asks for a location.
        const where = await locateUnit(admin, orgId, { kind: detail.unitKind, id: detail.unitId }).catch(() => null);
        if (where) {
          const placed = await actOnBreakdown(admin, orgId, req.auth!.userId, detail.id, detail.version, "located", {
            lat: where.lat, lng: where.lng, source: where.source, at: where.at,
          });
          if (placed.ok) detail = await readBreakdown(admin, orgId, detail.id, unitNumbersFor(req));
        }
      }
      res.status(opened.data.created ? 201 : 200).json({ created: opened.data.created, breakdown: detail });
    }),
  );

  router.post(
    "/:id/actions",
    validateBody(breakdownActionSchema),
    asyncHandler(async (req, res) => {
      if (refuseUnlessActor(req, res)) return;
      const id = recordId().safeParse(req.params.id);
      if (!id.success) {
        res.status(404).json(apiError("not_found", "That breakdown does not exist."));
        return;
      }
      const body = res.locals.body as BreakdownAction;
      const result = await actOnBreakdown(adminOf(req), req.auth!.orgId!, req.auth!.userId, id.data, body.version, body.action, payloadOf(body));
      if (!result.ok) {
        res.status(result.status).json(apiError(result.code, result.message));
        return;
      }
      res.json(result.data);
    }),
  );

  router.patch(
    "/shops/:shopId",
    validateBody(shopEditSchema),
    asyncHandler(async (req, res) => {
      if (refuseUnlessActor(req, res)) return;
      const id = recordId().safeParse(req.params.shopId);
      if (!id.success) {
        res.status(404).json(apiError("not_found", "That shop is not in your organisation."));
        return;
      }
      const result = await editShop(adminOf(req), req.auth!.orgId!, req.auth!.userId, id.data, res.locals.body as ShopEdit);
      if (!result.ok) {
        res.status(result.status).json(apiError(result.code, result.message));
        return;
      }
      res.json(result.data);
    }),
  );

  return router;
}
