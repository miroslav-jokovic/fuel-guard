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
  filePaperApplication,
  isPaperApplicationError,
  registerPaperApplicationDocument,
  type PaperApplicationError,
} from "../paperApplication.js";

/**
 * The signed paper application, uploaded where the hire is worked (ADD-AND-SEND-PLAN.md AS-5, D-AS4, D-AS6).
 *
 * The recruitment section and nothing more (D-AS4): an application is not a §382.401(a) record, so there is
 * no kind gate here — `hiringEvidence.ts`' router needs one only because two of its three kinds are testing
 * records. `paperApplication.ts` carries the reasoning for what is written.
 */
const statusOf = (e: PaperApplicationError): number =>
  e.code === "not_found" ? 404
    : e.code === "no_invitation" || e.code === "already_filed" ? 409
      : e.code === "sign_failed" || e.code === "insert_failed" ? 500
        : 400;

export function recruitmentPaperApplicationRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  router.post(
    "/applicants/:driverId/paper-application/document",
    requireOrg,
    requireSection("recruitment"),
    validateBody(hiringEvidenceUploadSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const result = await registerPaperApplicationDocument(
        admin, req.auth!.orgId!, req.auth!.userId, String(req.params.driverId ?? ""), res.locals.body as HiringEvidenceUpload,
      );
      if (isPaperApplicationError(result)) {
        res.status(statusOf(result)).json(apiError(result.code, result.message));
        return;
      }
      // No audit for a registration, `/records/:step/document`'s reason: the filing below is the act.
      res.status(201).json(result);
    }),
  );

  router.post(
    "/applicants/:driverId/paper-application",
    requireOrg,
    requireSection("recruitment"),
    validateBody(paperApplicationFileSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = String(req.params.driverId ?? "");
      const body = res.locals.body as PaperApplicationFiling;
      const result = await filePaperApplication(
        admin, orgId, req.auth!.userId, driverId, body, await carrierToday(admin, orgId),
      );
      if (isPaperApplicationError(result)) {
        res.status(statusOf(result)).json(apiError(result.code, result.message));
        return;
      }
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "compliance.paper_application_recorded",
        entity: "application_invitations",
        entityId: result.invitationId,
        meta: {
          driverId,
          documentId: result.documentId,
          recordId: result.recordId,
          signedOn: body.signed_on,
          replacedDocumentId: result.replacedDocumentId,
        },
      });
      res.status(201).json(result);
    }),
  );

  return router;
}
