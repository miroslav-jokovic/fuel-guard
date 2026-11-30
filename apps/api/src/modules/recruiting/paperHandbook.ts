import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import {
  DOCUMENT_CONTENT_TYPES,
  paperApplicationDateIssue,
  type DocumentContentType,
  type HiringEvidenceUpload,
  type PaperApplicationFiling,
} from "@silvicom/shared";
import { insertQualificationRecord, registerDocument } from "../evidence/index.js";

/**
 * The driver handbook, signed in ink and scanned in the office (ADD-AND-SEND-PLAN.md AS-5, D-AS3).
 *
 * Two calls, D1's shape (`hiringEvidence.ts`, `paperApplication.ts`): register the scan and PUT it, then file a
 * `qualification_records` row of kind `handbook` citing it, `detail.source = 'paper'`. The checklist's
 * "Handbook signed" step is done on ANY handbook record (`hiringChecklist.ts`), and the DQ file lists it, so the
 * row is the whole of the evidence — nothing on the invitation, nothing the link reads: the handbook is
 * signed on the link only after an application filed there (D-AW16), which a paper applicant never reaches.
 *
 * ── WHY THIS IS NOT THE CEREMONY'S ROW ───────────────────────────────────────────────────────
 * `handbook` is `CEREMONY_OWNED_KINDS` because a TYPED record cited no signed paper; the generic door keeps
 * refusing it. This door files only a record citing the scan the same request registered. 0376's one-per-
 * invitation index covers `source = 'handbook_signing'` only, so it does not refuse this row — and a handbook
 * already signed on the link IS refused here: the file has it, and a paper beside it would be a second copy.
 *
 * ⚠ EVERY QUERY ORG-FILTERS ITSELF. The service role bypasses RLS (`paperHandbook.test.ts`).
 */
export type PaperHandbookError = {
  code: "invalid_request" | "not_found" | "already_signed" | "sign_failed" | "insert_failed";
  message: string;
};
export const isPaperHandbookError = (v: object): v is PaperHandbookError => "code" in v && "message" in v;

export interface PaperHandbookUploadResult { documentId: string; uploadUrl: string; token: string; storagePath: string }
export interface PaperHandbookResult { recordId: string; documentId: string }

const isServiceError = (v: unknown): v is { error: string; code: string } =>
  typeof v === "object" && v !== null && "code" in v && "error" in v;

/** The applicant is this org's, and has no handbook signed on the link. */
async function refusal(admin: SupabaseClient, orgId: string, driverId: string): Promise<PaperHandbookError | null> {
  const { data: driver } = await admin
    .from("drivers")
    .select("id")
    .eq("org_id", orgId)
    .eq("id", driverId)
    .maybeSingle();
  if (!driver) return { code: "not_found", message: "That applicant is not in this organization." };
  const { data } = await admin
    .from("qualification_records")
    .select("id")
    .eq("org_id", orgId)
    .eq("driver_id", driverId)
    .eq("kind", "handbook")
    .eq("detail->>source", "handbook_signing")
    .limit(1);
  if ((data ?? []).length > 0) {
    return { code: "already_signed", message: "They already signed the handbook on their link. It is on file." };
  }
  return null;
}

/** The newest live invitation's id, kept on the record for a reader tracing it back; null when there is none. */
async function liveInvitationId(admin: SupabaseClient, orgId: string, driverId: string): Promise<string | null> {
  const { data } = await admin
    .from("application_invitations")
    .select("id")
    .eq("org_id", orgId)
    .eq("driver_id", driverId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(1);
  return ((data ?? []) as Array<{ id: string }>)[0]?.id ?? null;
}

export async function registerPaperHandbookDocument(
  admin: SupabaseClient, orgId: string, userId: string, driverId: string, body: HiringEvidenceUpload,
): Promise<PaperHandbookUploadResult | PaperHandbookError> {
  if (!(DOCUMENT_CONTENT_TYPES as readonly string[]).includes(body.content_type)) {
    return { code: "invalid_request", message: "Upload a PDF or an image (JPEG, PNG, WebP or HEIC)." };
  }
  const refused = await refusal(admin, orgId, driverId);
  if (refused) return refused;
  const registered = await registerDocument(admin, orgId, userId, {
    id: body.document_id,
    subjectType: "driver",
    subjectId: driverId,
    kind: "handbook",
    contentType: body.content_type as DocumentContentType,
    sha256: body.sha256,
    bytes: body.bytes ?? null,
    page: 1,
    variant: "original",
    capturedAt: null,
  });
  if (isServiceError(registered)) {
    return { code: registered.code === "sign_failed" ? "sign_failed" : "insert_failed", message: registered.error };
  }
  return { documentId: registered.documentId, uploadUrl: registered.uploadUrl, token: registered.token, storagePath: registered.storagePath };
}

export async function filePaperHandbook(
  admin: SupabaseClient, orgId: string, userId: string, driverId: string, body: PaperApplicationFiling, today: string,
): Promise<PaperHandbookResult | PaperHandbookError> {
  const dateIssue = paperApplicationDateIssue(body.signed_on, today);
  if (dateIssue) return { code: "invalid_request", message: dateIssue };
  const refused = await refusal(admin, orgId, driverId);
  if (refused) return refused;

  const { data: doc } = await admin
    .from("documents")
    .select("id, subject_type, subject_id, kind")
    .eq("org_id", orgId)
    .eq("id", body.document_id)
    .maybeSingle();
  const scan = doc as { subject_type: string; subject_id: string; kind: string } | null;
  if (!scan) return { code: "not_found", message: "That scan is not on file." };
  if (scan.subject_type !== "driver" || scan.subject_id !== driverId) {
    return { code: "invalid_request", message: "That scan belongs to a different driver." };
  }
  if (scan.kind !== "handbook") return { code: "invalid_request", message: "That scan was not uploaded as a handbook." };

  // A retried POST must not file a second record of one paper (`fileHiringEvidence`' rule).
  const { data: existing } = await admin
    .from("qualification_records")
    .select("id")
    .eq("org_id", orgId)
    .eq("driver_id", driverId)
    .eq("document_id", body.document_id)
    .maybeSingle();
  const found = (existing as { id: string } | null)?.id;
  if (found) return { recordId: found, documentId: body.document_id };

  const inserted = await insertQualificationRecord(admin, orgId, userId, {
    id: randomUUID(),
    driverId,
    kind: "handbook",
    occurredOn: body.signed_on,
    coversUntil: null,
    result: "Signed on paper",
    performedBy: null,
    reference: null,
    documentId: body.document_id,
    detail: { source: "paper", hiring_step: "handbook", invitation_id: await liveInvitationId(admin, orgId, driverId), recorded_by: userId },
  });
  if (isServiceError(inserted)) return { code: "insert_failed", message: inserted.error };
  return { recordId: inserted.id, documentId: body.document_id };
}
