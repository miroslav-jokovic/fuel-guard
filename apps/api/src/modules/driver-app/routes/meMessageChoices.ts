import { Router } from "express";
import { driverMessageChoiceRequestSchema, type DriverMessageChoiceRequest } from "@silvicom/shared";
import { requireOrg, requireRole } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { resolveDriverId } from "../dutySessions.js";
import { driverMessageChoicesFor, recordDriverMessageChoice } from "../../messaging/index.js";

/**
 * The driver's own message categories, under `/api/me` (OPERATIONS-ORCHESTRATOR-PLAN D-ORC37; the control
 * ORC-M4's log left to the driver app's lane). Before this, the only way to stop idle reminders was to reply
 * STOP to a text, which stops every text on the line, and nothing in the app could do it at all.
 *
 * ── WHAT IT WRITES, AND THROUGH WHAT ─────────────────────────────────────────────────────────────
 * One `driver_message_optouts` fact, `source: driver_app`, through messaging's writer
 * (`recordDriverMessageChoice`): the table is messaging's, and this BFF is an edge into it, not a second
 * writer. Either state: the app's control stops a category and resumes it. The same newest-fact rule decides
 * for the list here, for both driver actions' refusal (`optedOutOf`) and for a START: a text's START lifts
 * only what a text's STOP recorded (`categoriesStartLifts`), so a choice made here is never undone by a text.
 *
 * The app MAY resume a category a text's STOP stopped. The newest fact is the driver's latest word, and here
 * the driver is signed in as themselves. It lifts the category only: the number's own STOP
 * (`driver_text_numbers`, D-TR19) is untouched, so texts stay off until the driver replies START.
 *
 * ── WHOSE CHOICE ────────────────────────────────────────────────────────────────────────────────
 * The driver is the TOKEN's: `resolveDriverId` (active drivers only, as every /api/me route). The body also
 * names `driverId`, which the read below handed the app, and a body naming any other driver is refused 403.
 * That is not where identity comes from; it is a check that the screen the driver tapped was loaded for the
 * person now signed in. A shared truck phone that changed hands between the read and the tap would otherwise
 * record one driver's tap as the other's word, in a table that is never edited.
 *
 * A choice already in force writes nothing: a double tap or a retried request adds no second fact. Every
 * query is org-scoped inside messaging's reader and writer; the service role bypasses RLS.
 */
export function meMessageChoicesRouter(): Router {
  const router = Router();
  const driverOnly = [requireOrg, requireRole("driver")] as const;

  router.get(
    "/message-choices",
    ...driverOnly,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      res.json({ driverId, choices: await driverMessageChoicesFor(admin, orgId, driverId) });
    }),
  );

  router.post(
    "/message-choices",
    ...driverOnly,
    validateBody(driverMessageChoiceRequestSchema),
    asyncHandler(async (req, res) => {
      const body = res.locals.body as DriverMessageChoiceRequest;
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      if (body.driverId !== driverId) {
        res.status(403).json(apiError("not_your_driver_record", "That choice was made for another driver. Open the screen again and choose."));
        return;
      }

      const current = (await driverMessageChoicesFor(admin, orgId, driverId)).find((c) => c.category === body.category);
      const wantReceiving = body.state === "resumed";
      if (current && current.receiving === wantReceiving) {
        res.json({ driverId, choices: await driverMessageChoicesFor(admin, orgId, driverId) });
        return;
      }

      await recordDriverMessageChoice(admin, {
        orgId, driverId, category: body.category, state: body.state, source: "driver_app", at: new Date().toISOString(),
      });
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: body.state === "opted_out" ? "driver.message_category_stopped" : "driver.message_category_resumed",
        entity: "driver_message_optouts",
        entityId: driverId,
        meta: { driver_id: driverId, category: body.category, source: "driver_app" },
      });
      res.json({ driverId, choices: await driverMessageChoicesFor(admin, orgId, driverId) });
    }),
  );

  return router;
}
