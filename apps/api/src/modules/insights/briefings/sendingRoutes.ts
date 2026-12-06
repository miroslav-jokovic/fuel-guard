import { Router, type Request } from "express";
import { briefingSendingSaveSchema, type BriefingSendingSave } from "@silvicom/shared";
import { requireAuth, requireOrg, requireSection } from "../../../middleware/auth.js";
import { requireSurface } from "../../../middleware/requireSurface.js";
import { asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { readBriefingSending, readBriefingSendingOn, saveBriefingSendingOn } from "./sending.js";

/**
 * `/api/briefing-settings` — whether the daily and the weekly operations briefing are sent (0727; owner
 * ruling 2026-12-06: off unless switched on). Its own path rather than under `/api/briefings`, whose
 * `/:id` and Briefings-screen gate are the reader's, not an admin's.
 *
 * The SCREEN that saves it is Settings › Notifications, on each briefing's card beside who receives it,
 * so the gate is that screen's pair (`settings: manage`, then `admin.settings.notifications`, D-SURF5) —
 * the same as the lumper reminder's switch (`mcleod/lumper/reminderSettingsRoutes.ts`).
 *
 * Every change is on the Audit page with the old and the new answer: "who turned the briefing off" is
 * answered nowhere else.
 */
export function briefingSendingRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireSection("settings"), requireSurface("admin.settings.notifications"));
  const adminOf = (req: Request) => getSupabaseAdmin(getAppLocals(req).env);

  router.get(
    "/",
    asyncHandler(async (req, res) => {
      res.json(await readBriefingSending(adminOf(req), req.auth!.orgId!));
    }),
  );

  router.put(
    "/",
    validateBody(briefingSendingSaveSchema),
    asyncHandler(async (req, res) => {
      const admin = adminOf(req);
      const orgId = req.auth!.orgId!;
      const next = res.locals.body as BriefingSendingSave;
      const before = await readBriefingSendingOn(admin, orgId, next.kind);
      await saveBriefingSendingOn(admin, orgId, req.auth!.userId, next.kind, next.on, new Date());
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "settings.briefing_sending_saved",
        entity: "briefing_settings",
        // The carrier, as the other Settings saves do (an audit entity id is a uuid); the kind is in meta.
        entityId: orgId,
        meta: { kind: next.kind, before: { on: before }, after: { on: next.on } },
      });
      res.json(await readBriefingSending(admin, orgId));
    }),
  );

  return router;
}
