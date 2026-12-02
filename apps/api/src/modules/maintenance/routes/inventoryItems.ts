import { Router } from "express";
import { z } from "zod";
import { equipmentItemInputSchema, equipmentItemPatchSchema } from "@silvicom/shared";
import { requireAuth, requireOrg, requireSection } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { createItem, deleteItem, listItems, updateItem } from "../inventory/items.js";
import { statusForServiceError } from "../inventory/httpStatus.js";
import { isServiceError } from "../inventory/types.js";

/**
 * `/api/maintenance/inventory/items` — saved equipment items (EQUIPMENT-ITEMS-PLAN.md EI2, 0688).
 *
 * Its own prefix, for `asset-types`' reason: `/assets/items` would sit one segment under the same
 * router as `/assets/:id`. Gated exactly as adding equipment is — maintenance view to read, manage to
 * write (D-EI8, Q-EI2 ruled 2026-12-01) — because creating an item is part of the same act.
 *
 * Audited on every write: an item's default cost and warranty become every new piece's, so "who set
 * tablets to $1 and 12 months" is a question with consequences.
 */

const listSchema = z.object({ includeArchived: z.enum(["true", "false"]).optional() });

export function inventoryItemsRouter(): Router {
  const router = Router();
  router.use(requireAuth);
  const canView = requireSection("maintenance", "view");
  const canManage = requireSection("maintenance");

  router.get(
    "/",
    requireOrg,
    canView,
    asyncHandler(async (req, res) => {
      const parsed = listSchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json(apiError("bad_request", "Check the filter values."));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const result = await listItems(admin, req.auth!.orgId!, { includeArchived: parsed.data.includeArchived === "true" });
      if (isServiceError(result)) {
        res.status(statusForServiceError(result.code)).json(apiError(result.code, result.error));
        return;
      }
      res.json({ ok: true, ...result });
    }),
  );

  router.post(
    "/",
    requireOrg,
    canManage,
    validateBody(equipmentItemInputSchema),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const body = res.locals.body as z.infer<typeof equipmentItemInputSchema>;
      const result = await createItem(admin, orgId, body, req.auth!.userId ?? null);
      if (isServiceError(result)) {
        res.status(statusForServiceError(result.code)).json(apiError(result.code, result.error));
        return;
      }
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "maintenance.equipment_item_created",
        entity: "equipment_items",
        entityId: result.id,
        meta: { name: result.name, defaultCost: result.defaultCost, warrantyMonths: result.warrantyMonths },
      });
      res.status(201).json({ ok: true, item: result });
    }),
  );

  router.patch(
    "/:id",
    requireOrg,
    canManage,
    validateBody(equipmentItemPatchSchema),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const body = res.locals.body as z.infer<typeof equipmentItemPatchSchema>;
      const result = await updateItem(admin, orgId, String(req.params.id ?? ""), body);
      if (isServiceError(result)) {
        res.status(statusForServiceError(result.code)).json(apiError(result.code, result.error));
        return;
      }
      if (!result) {
        res.status(404).json(apiError("not_found", "That item does not exist."));
        return;
      }
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "maintenance.equipment_item_updated",
        entity: "equipment_items",
        entityId: result.id,
        meta: { name: result.name, changed: Object.keys(body) },
      });
      res.json({ ok: true, item: result });
    }),
  );

  router.delete(
    "/:id",
    requireOrg,
    canManage,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const id = String(req.params.id ?? "");
      const result = await deleteItem(admin, orgId, id);
      if (isServiceError(result)) {
        res.status(statusForServiceError(result.code)).json(apiError(result.code, result.error));
        return;
      }
      if (!result) {
        res.status(404).json(apiError("not_found", "That item does not exist."));
        return;
      }
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "maintenance.equipment_item_deleted",
        entity: "equipment_items",
        entityId: id,
        meta: {},
      });
      res.json({ ok: true });
    }),
  );

  return router;
}
