import type { PaperReviewItem } from "./paperIntakeContract.js";
import { z } from "zod";
import { recordId } from "./recordId.js";
import { createSourceRequestSchema } from "./documentReadingContract.js";
import type { DocumentKind } from "./complianceContract.js";

/**
 * A driver's own paper from the app — the med card and the renewed CDL (DRIVER-APP-ENTERPRISE-PLAN S8g, DF-14; owner
 * ruling Q-DA4, 2026-12-04). The photo goes through the document reader's own upload (`registerUpload`, a signed URL
 * into its private bucket — no storage policy for drivers) and lands as ONE review row in paper intake's queue
 * (`file_intake_items`, 0505), scoped to the driver. Safety files it or sets it aside in the review drawer; nothing
 * reaches `documents` or `certifications` unread, because `resolveMedicalExpiry` ranks a filed scan above McLeod and
 * Med-Stop.
 *
 * One photo per paper: a med card is one page, and a CDL's expiry is on its front. A back side is not asked for.
 */
export const DRIVER_DOCUMENT_KINDS = ["medical_card", "cdl"] as const satisfies readonly DocumentKind[];
export type DriverDocumentKind = (typeof DRIVER_DOCUMENT_KINDS)[number];

export const DRIVER_DOCUMENT_LABELS: Record<DriverDocumentKind, string> = {
  medical_card: "Medical card",
  cdl: "CDL (renewed)",
};

/** Register the photo: the reader's own request, less the file name (the server names it). */
export const driverDocumentUploadRequestSchema = createSourceRequestSchema.omit({ fileName: true });
export type DriverDocumentUploadRequest = z.infer<typeof driverDocumentUploadRequestSchema>;

/**
 * Send it for review. `action_id` is the outbox record id and becomes the review row's id, so a resend is the same row.
 * `sha256` must be the bytes registered, which the intake checks against what was uploaded.
 */
export const driverDocumentSubmitSchema = z.object({
  action_id: recordId(),
  kind: z.enum(DRIVER_DOCUMENT_KINDS),
  source_id: recordId(),
  sha256: driverDocumentUploadRequestSchema.shape.sha256,
});
export type DriverDocumentSubmit = z.infer<typeof driverDocumentSubmitSchema>;

/**
 * One photo a driver sent, waiting in Safety's review queue (DOC2, Q-DA4). It is the drawer's row plus when it came
 * and whether the reader is still on it: while `reading`, the dates are not proposed yet and the person may wait a
 * minute or fill them from the photo themselves.
 */
export interface DriverSentPaperDto extends PaperReviewItem {
  sentAt: string;
  reading: boolean;
}

export interface DriverSentPapersResponse {
  items: DriverSentPaperDto[];
}
