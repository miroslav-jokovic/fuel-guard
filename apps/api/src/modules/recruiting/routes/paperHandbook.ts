import { Router } from "express";
import type { Request, Response } from "express";
import {
  hiringEvidenceUploadSchema,
  paperApplicationFileSchema,
  type HiringEvidenceUpload,
  type PaperApplicationFiling,
} from "@silvicom/shared";
import { requireAuth, requireOrg, requireSection } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { carrierToday } from "../carrierClock.js";
import {
  filePaperHandbook,
  isPaperHandbookError,
  registerPaperHandbookDocument,
  type PaperHandbookError,
} from "../paperHandbook.js";

/**
 * The driver handbook signed on paper, uploaded from the applicant's Handbook step (ADD-AND-SEND-PLAN.md AS-5,
 * D-AS3, D-AS4). The recruitment section and nothing more: a handbook is not a §382.401(a) record. The filing
 * body is the paper application's (`paperApplicationFileSchema`: the scan and the date written on the paper).
 * `paperHandbook.ts` carries the reasoning for what is written.
 */
const statusOf = (e: PaperHandbookError): number =>
  e.code === "not_found" ? 404
    : e.code === "already_signed" ? 409
      : e.code === "sign_failed" || e.code === "insert_failed" ? 500
        : 400;

export function recruitmentPaperHandbookRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.post(
    "/applicants/:driverId/paper-handbook/document",
    requireOrg,
    requireSection("recruitment"),
    validateBody(hiringEvidenceUploadSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const result = await registerPaperHandbookDocument(
        admin, req.auth!.orgId!, req.auth!.userId, String(req.params.driverId ?? ""), res.locals.body as HiringEvidenceUpload,
      );
      if (isPaperHandbookError(result)) {
        res.status(statusOf(result)).json(apiError(result.code, result.message));
        return;
      }
      // No audit for a registration: the filing below is the act.
      res.status(201).json(result);
    }),
  );

  router.post(
    "/applicants/:driverId/paper-handbook",
    requireOrg,
    requireSection("recruitment"),
    validateBody(paperApplicationFileSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = String(req.params.driverId ?? "");
      const body = res.locals.body as PaperApplicationFiling;
      const result = await filePaperHandbook(admin, orgId, req.auth!.userId, driverId, body, await carrierToday(admin, orgId));
      if (isPaperHandbookError(result)) {
        res.status(statusOf(result)).json(apiError(result.code, result.message));
        return;
      }
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "compliance.paper_handbook_recorded",
        entity: "qualification_records",
        entityId: result.recordId,
        meta: { driverId, documentId: result.documentId, signedOn: body.signed_on },
      });
      res.status(201).json(result);
    }),
  );

  return router;
}
