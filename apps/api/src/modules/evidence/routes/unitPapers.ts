import { Router } from "express";
import type { Request, Response } from "express";
import {
  isRecordId,
  unitPaperAcceptSchema,
  unitPaperDiscardSchema,
  type UnitPaperAcceptRequest,
  type UnitPaperDiscardRequest,
} from "@silvicom/shared";
import { requireOrg, requireSection } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { dispatchJob } from "../../../queue/dispatch.js";
import { acceptUnitPapers, discardUnitPaper, listUnitPaperReview } from "../intake/unitPaperReview.js";

/**
 * Unit papers to check (UNIT-RECORDS-PLAN UR2). Mounted inside the compliance router, which has run
 * `requireAuth`.
 *
 *   GET  /unit-papers                    → every truck and trailer paper waiting for its dates, in groups
 *   POST /unit-papers/read               → hand the papers on file with no record to the reader (one job)
 *   POST /unit-papers/accept             → accept or correct dates; writes the certifications
 *   POST /unit-papers/items/:id/discard  → set a paper aside (it stays on file, with no record)
 *
 * Every route is `equipment: manage` (Q-UR3, owner 2026-12-01): the people the equipment alerts already go
 * to, read from the permissions matrix — never a role list here.
 */
export function unitPapersRouter(): Router {
  const router = Router();
  const gate = [requireOrg, requireSection("equipment", "manage")];

  router.get(
    "/unit-papers",
    ...gate,
    asyncHandler(async (req: Request, res: Response) => {
      res.json(await listUnitPaperReview(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!));
    }),
  );

  router.post(
    "/unit-papers/read",
    ...gate,
    asyncHandler(async (req: Request, res: Response) => {
      const orgId = req.auth!.orgId!;
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      // Round 0's key: a second click while the first run is queued or running is the same run.
      const result = await dispatchJob(admin, env, "unit_paper_propose", {
        orgId,
        payload: { requestedBy: req.auth!.userId, round: 0 },
        dedupKey: `unit_paper_propose:${orgId}:0`,
        requestedBy: req.auth!.userId,
      });
      if (!("conflict" in result)) {
        await writeAudit(admin, { orgId, actorId: req.auth!.userId, action: "compliance.unit_papers_read_queued", entity: "file_intake_items", meta: {} });
      }
      res.status(202).json({ queued: !("conflict" in result) });
    }),
  );

  router.post(
    "/unit-papers/accept",
    ...gate,
    validateBody(unitPaperAcceptSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = res.locals.body as UnitPaperAcceptRequest;
      const orgId = req.auth!.orgId!;
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const result = await acceptUnitPapers(admin, orgId, req.auth!.userId, body);
      if (result.accepted.length) {
        await writeAudit(admin, {
          orgId,
          actorId: req.auth!.userId,
          action: "compliance.unit_papers_accepted",
          entity: "file_intake_items",
          meta: { bulk: body.bulk, accepted: result.accepted.length, refused: result.refused.length, items: body.items.filter((i) => result.accepted.includes(i.id)) },
        });
      }
      res.json(result);
    }),
  );

  router.post(
    "/unit-papers/items/:id/discard",
    ...gate,
    validateBody(unitPaperDiscardSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const itemId = String(req.params.id);
      if (!isRecordId(itemId)) {
        res.status(400).json(apiError("bad_id", "Not a paper waiting for review."));
        return;
      }
      const body = res.locals.body as UnitPaperDiscardRequest;
      const orgId = req.auth!.orgId!;
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const result = await discardUnitPaper(admin, orgId, req.auth!.userId, itemId);
      if ("code" in result) {
        res.status(404).json(apiError(result.code, result.error));
        return;
      }
      // The row has no reason column; why a paper was set aside lives in the audit row (PI5's precedent).
      await writeAudit(admin, { orgId, actorId: req.auth!.userId, action: "compliance.unit_paper_discarded", entity: "file_intake_items", entityId: itemId, meta: { reason: body.reason } });
      res.json(result);
    }),
  );

  return router;
}
