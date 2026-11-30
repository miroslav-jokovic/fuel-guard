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
 * The signed paper application, uploaded in the office (ADD-AND-SEND-PLAN.md AS-5, D-AS6, D-AS14).
 *
 * Two calls, D1's shape (`hiringEvidence.ts`): register the scan and PUT it to the signed URL, then file it.
 * `paperApplicationContract.ts` says why one filing writes three rows; this file writes them.
 *
 * ── WHOSE APPLICATION ────────────────────────────────────────────────────────────────────────
 * The applicant's LIVE invitation — the newest unrevoked one, the rule `applicantChecklist.ts` reads by —
 * because the checklist and the link read the paper off that row. "Add" (AS-4) creates one for every new
 * applicant, so the only applicant without one is somebody nobody has added; they are told to add them.
 * An application already filed by the applicant's own signing (`submitted_at`) is refused: the file has
 * its §391.21 application, and a second one beside it would leave a reviewer asking which one is true.
 *
 * ⚠ EVERY QUERY ORG-FILTERS ITSELF. The service role bypasses RLS (`paperApplication.test.ts`).
 */
export type PaperApplicationError = {
  code: "invalid_request" | "not_found" | "no_invitation" | "already_filed" | "sign_failed" | "insert_failed";
  message: string;
};
export const isPaperApplicationError = (v: object): v is PaperApplicationError => "code" in v && "message" in v;

export interface PaperApplicationUploadResult { documentId: string; uploadUrl: string; token: string; storagePath: string }
export interface PaperApplicationResult {
  recordId: string;
  documentId: string;
  invitationId: string;
  /** The scan this one replaced on the invitation, when the office uploaded a better copy. Kept on file. */
  replacedDocumentId: string | null;
}

interface LiveInvitation {
  id: string;
  submitted_at: string | null;
  paper_application_document_id: string | null;
}

const isServiceError = (v: unknown): v is { error: string; code: string } =>
  typeof v === "object" && v !== null && "code" in v && "error" in v;

/** The applicant's live invitation, or the refusal that says why there is none to file against. */
async function liveInvitation(
  admin: SupabaseClient, orgId: string, driverId: string,
): Promise<LiveInvitation | PaperApplicationError> {
  const { data: driver } = await admin
    .from("drivers")
    .select("id")
    .eq("org_id", orgId)
    .eq("id", driverId)
    .maybeSingle();
  if (!driver) return { code: "not_found", message: "That applicant is not in this organization." };
  const { data } = await admin
    .from("application_invitations")
    .select("id, submitted_at, paper_application_document_id")
    .eq("org_id", orgId)
    .eq("driver_id", driverId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false })
    .limit(1);
  const inv = ((data ?? []) as LiveInvitation[])[0];
  if (!inv) {
    return { code: "no_invitation", message: "Add them as an applicant first, then upload their paper application." };
  }
  if (inv.submitted_at) {
    return { code: "already_filed", message: "They already signed their application on the link. It is on file." };
  }
  return inv;
}

export async function registerPaperApplicationDocument(
  admin: SupabaseClient, orgId: string, userId: string, driverId: string, body: HiringEvidenceUpload,
): Promise<PaperApplicationUploadResult | PaperApplicationError> {
  if (!(DOCUMENT_CONTENT_TYPES as readonly string[]).includes(body.content_type)) {
    return { code: "invalid_request", message: "Upload a PDF or an image (JPEG, PNG, WebP or HEIC)." };
  }
  const inv = await liveInvitation(admin, orgId, driverId);
  if (isPaperApplicationError(inv)) return inv;
  const registered = await registerDocument(admin, orgId, userId, {
    id: body.document_id,
    subjectType: "driver",
    subjectId: driverId,
    // Composed here, never taken from the caller (`hiringEvidence.ts`' rule).
    kind: "employment_application",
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
  return {
    documentId: registered.documentId,
    uploadUrl: registered.uploadUrl,
    token: registered.token,
    storagePath: registered.storagePath,
  };
}

/** The scan must be this org's, about THIS applicant, and registered as an application. */
async function scanRefusal(
  admin: SupabaseClient, orgId: string, driverId: string, documentId: string,
): Promise<PaperApplicationError | null> {
  const { data } = await admin
    .from("documents")
    .select("id, subject_type, subject_id, kind")
    .eq("org_id", orgId)
    .eq("id", documentId)
    .maybeSingle();
  const doc = data as { subject_type: string; subject_id: string; kind: string } | null;
  if (!doc) return { code: "not_found", message: "That scan is not on file." };
  if (doc.subject_type !== "driver" || doc.subject_id !== driverId) {
    return { code: "invalid_request", message: "That scan belongs to a different driver." };
  }
  if (doc.kind !== "employment_application") {
    return { code: "invalid_request", message: "That scan was not uploaded as an application." };
  }
  return null;
}

export async function filePaperApplication(
  admin: SupabaseClient, orgId: string, userId: string, driverId: string, body: PaperApplicationFiling, today: string,
): Promise<PaperApplicationResult | PaperApplicationError> {
  const dateIssue = paperApplicationDateIssue(body.signed_on, today);
  if (dateIssue) return { code: "invalid_request", message: dateIssue };
  const inv = await liveInvitation(admin, orgId, driverId);
  if (isPaperApplicationError(inv)) return inv;
  const refusal = await scanRefusal(admin, orgId, driverId, body.document_id);
  if (refusal) return refusal;

  // A retried POST after a dropped response must not file a second record of one paper: §391.51 review
  // counts records (`fileHiringEvidence`' rule, same hazard).
  const { data: existing } = await admin
    .from("qualification_records")
    .select("id")
    .eq("org_id", orgId)
    .eq("driver_id", driverId)
    .eq("document_id", body.document_id)
    .maybeSingle();
  let recordId = (existing as { id: string } | null)?.id ?? null;
  if (!recordId) {
    const inserted = await insertQualificationRecord(admin, orgId, userId, {
      id: randomUUID(),
      driverId,
      kind: "employment_application",
      occurredOn: body.signed_on,
      coversUntil: null,
      result: null,
      performedBy: null,
      reference: null,
      documentId: body.document_id,
      // `source: 'paper'` is how the DQ file and a later reader tell this row from the signed PDF's filing.
      detail: { source: "paper", invitation_id: inv.id, recorded_by: userId },
    });
    if (isServiceError(inserted)) return { code: "insert_failed", message: inserted.error };
    recordId = inserted.id;
  }

  // Pointing the invitation at the scan is what the checklist and the link read. A better copy replaces the
  // pointer only; the earlier scan and its record stay on file (append-only evidence).
  if (inv.paper_application_document_id !== body.document_id) {
    const { error } = await admin
      .from("application_invitations")
      .update({
        paper_application_document_id: body.document_id,
        paper_application_recorded_at: new Date().toISOString(),
        paper_application_recorded_by: userId,
      })
      .eq("org_id", orgId)
      .eq("id", inv.id);
    if (error) return { code: "insert_failed", message: error.message };
  }
  return {
    recordId,
    documentId: body.document_id,
    invitationId: inv.id,
    replacedDocumentId:
      inv.paper_application_document_id && inv.paper_application_document_id !== body.document_id
        ? inv.paper_application_document_id
        : null,
  };
}
