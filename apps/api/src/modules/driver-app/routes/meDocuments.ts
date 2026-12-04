import { Router } from "express";
import {
  driverDocumentSubmitSchema,
  driverDocumentUploadRequestSchema,
  type DriverDocumentSubmit,
  type DriverDocumentUploadRequest,
} from "@silvicom/shared";
import { requireOrg, requireRole } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { dispatchJob } from "../../../queue/dispatch.js";
import { intakeDedupKey, registerUpload } from "../../document-reading/index.js";
import { queueDriverPaper } from "../../evidence/index.js";
import { resolveDriverId } from "../dutySessions.js";

/**
 * "Send my med card / CDL" (DRIVER-APP-ENTERPRISE-PLAN S8g, DF-14; Q-DA4 ruled 2026-12-04).
 *
 *   POST /api/me/documents/uploads  → the reader's signed upload URL for the photo (or "already have it")
 *   POST /api/me/documents          → read it in as this driver's scan, and put it in Safety's review queue
 *
 * Nothing here files anything: the row waits for a person in paper intake's drawer (D-UF8), who files it into the DQ
 * file or sets it aside. The photo is read with `compliance_paper`, the profile paper intake reads with, so the
 * reviewer sees what the reader made of it.
 *
 * The audit names the review row and the kind; the photo itself is a medical or licence document and never leaves
 * the reader's private bucket except through the drawer's signed URL.
 */
export function meDocumentsRouter(): Router {
  const router = Router();
  const driverOnly = [requireOrg, requireRole("driver")] as const;

  router.post(
    "/documents/uploads",
    ...driverOnly,
    validateBody(driverDocumentUploadRequestSchema),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      if (!(await resolveDriverId(admin, orgId, req.auth!.userId))) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      const body = res.locals.body as DriverDocumentUploadRequest;
      const out = await registerUpload(admin, orgId, { ...body, fileName: "driver-document.jpg" });
      if ("code" in out) {
        res.status(502).json(apiError(out.code, out.error));
        return;
      }
      res.status(out.duplicate ? 200 : 201).json(out);
    }),
  );

  router.post(
    "/documents",
    ...driverOnly,
    validateBody(driverDocumentSubmitSchema),
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      const orgId = req.auth!.orgId!;
      const userId = req.auth!.userId;
      const driverId = await resolveDriverId(admin, orgId, userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      const body = res.locals.body as DriverDocumentSubmit;
      // The intake first: it is idempotent (its own dedup key), and a review row whose photo never reads in would
      // be a row the reviewer cannot open.
      // `{ conflict }` is the same photo already being read in (its dedup key) — a resend, and as good as queued.
      await dispatchJob(admin, env, "document_intake", {
        orgId,
        payload: {
          sourceId: body.source_id,
          sha256: body.sha256,
          profile: "compliance_paper",
          requestedBy: userId,
          origin: { kind: "driver_scan", ref: body.action_id, driverId },
        },
        dedupKey: intakeDedupKey(body.source_id),
        requestedBy: userId,
      });
      const r = await queueDriverPaper(admin, orgId, { itemId: body.action_id, sourceId: body.source_id, driverId, kind: body.kind });
      if (r.stored === "new") {
        await writeAudit(admin, {
          orgId, actorId: userId, action: "driver.document_sent",
          entity: "file_intake_items", entityId: body.action_id, meta: { kind: body.kind, driverId },
        });
      }
      res.status(r.stored === "new" ? 201 : 200).json({ status: r.stored === "new" ? "sent" : "replayed" });
    }),
  );

  return router;
}
