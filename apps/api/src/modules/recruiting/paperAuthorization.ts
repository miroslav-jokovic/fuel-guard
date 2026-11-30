import type { SupabaseClient } from "@supabase/supabase-js";
import { DOCUMENT_CONTENT_TYPES, allReleasesOnFile, type DocumentContentType, type HiringEvidenceUpload } from "@silvicom/shared";
import { registerDocument } from "../evidence/index.js";

/**
 * A permission signed on paper, and its scan (MV3, D-MVR2).
 *
 * ── WHY THE SCAN IS REQUIRED ──────────────────────────────────────────────────────────────────
 * `POST /authorizations` has accepted `method: "wet_signature"` since 0215, with the scan optional
 * and nothing calling it (Q-HUI6). A wet signature with no paper behind it is the office's word that
 * somebody signed — and the permissions are what make an MVR, a PSP pull and a §391.23 inquiry
 * lawful, so "we say they signed" is the one thing an auditor must never be left holding. Now that
 * the office has a button for it, the scan is required for that method, and it must be a document
 * filed against THIS driver in THIS org: a row citing another person's scan is a cross-contaminated
 * file (`hiringEvidence.ts`'s `checkDocument`, whose reasoning this repeats).
 *
 * ⚠ The scan is filed as kind `other`. A signed release is not one of the §391.51 record kinds, and
 * none of the six is a test RESULT, so no §382.401(a) restriction applies to it.
 */

/** `registerDocument`'s refusal shape — the same local guard `hiringEvidence.ts` uses. */
const isServiceError = (v: unknown): v is { error: string; code: string } =>
  typeof v === "object" && v !== null && "error" in v && "code" in v;

export interface PaperAuthorizationError {
  code: "invalid_request" | "not_found" | "sign_failed" | string;
  message: string;
}

export const isPaperAuthorizationError = (v: unknown): v is PaperAuthorizationError =>
  typeof v === "object" && v !== null && "code" in v && "message" in v;

export async function registerPaperAuthorizationScan(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  driverId: string,
  body: HiringEvidenceUpload,
): Promise<{ documentId: string; uploadUrl: string; token: string; storagePath: string } | PaperAuthorizationError> {
  if (!(DOCUMENT_CONTENT_TYPES as readonly string[]).includes(body.content_type)) {
    return { code: "invalid_request", message: "Upload a PDF or an image (JPEG, PNG, WebP or HEIC)." };
  }
  const { data: driver } = await admin
    .from("drivers")
    .select("id")
    .eq("id", driverId)
    .eq("org_id", orgId)
    .maybeSingle();
  if (!driver) return { code: "not_found", message: "That applicant is not in this organization." };

  const registered = await registerDocument(admin, orgId, userId, {
    id: body.document_id,
    subjectType: "driver",
    subjectId: driverId,
    kind: "other",
    contentType: body.content_type as DocumentContentType,
    sha256: body.sha256,
    bytes: body.bytes ?? null,
    page: 1,
    variant: "original",
    capturedAt: null,
  });
  if (isServiceError(registered)) return { code: registered.code, message: registered.error };
  return {
    documentId: registered.documentId,
    uploadUrl: registered.uploadUrl,
    token: registered.token,
    storagePath: registered.storagePath,
  };
}

/** Null when the grant may be written; otherwise why not. */
export async function paperScanRefusal(
  admin: SupabaseClient,
  orgId: string,
  driverId: string,
  method: string,
  documentId: string | null | undefined,
): Promise<PaperAuthorizationError | null> {
  if (!documentId) {
    // G-9 (Q-AW15's default): a documented VERBAL consent needs its documentation too — the note or
    // recording that is the only proof it happened. Only `esign` carries its own evidence.
    if (method === "wet_signature") return { code: "invalid_request", message: "A paper signature needs the scan of the signed page." };
    if (method === "verbal_documented") return { code: "invalid_request", message: "A verbal consent needs the scan of its written record." };
    return null;
  }
  const { data } = await admin
    .from("documents")
    .select("id, subject_type, subject_id")
    .eq("id", documentId)
    .eq("org_id", orgId)
    .maybeSingle();
  const doc = data as { subject_type: string; subject_id: string } | null;
  if (!doc) return { code: "not_found", message: "That scan is not on file." };
  if (doc.subject_type !== "driver" || doc.subject_id !== driverId) {
    return { code: "invalid_request", message: "That scan belongs to a different driver." };
  }
  return null;
}

/**
 * The office's paper grant closes the permissions on the link, as the applicant's last e-signature does
 * (ADD-AND-SEND-PLAN.md AS-0, D-AS2).
 *
 * ── WHY, MEASURED ON 2026-11-30 ───────────────────────────────────────────────────────────────
 * `releases_completed_at` was stamped ONLY by `record_driver_release` (0376), the applicant's e-sign RPC.
 * A link whose every permission the office filed on paper kept the stamp null for good: the page's
 * ceremony finished on the client only, the nudge sweep read the link as "stopped in Part 1" and rotated
 * its token, and the checklist's `paperOnlyPurposes` could not tell paper-complete from not started. Mixed
 * links were fine — the applicant's last e-signature counted the paper rows too (`v_signed` counts every
 * method) — so the hole was exactly "all on paper", which D-AS2 makes the normal case.
 *
 * ── WHY EVERY PURPOSE AND NOT A COUNT ─────────────────────────────────────────────────────────
 * The RPC compares a row count with `APPLICATION_RELEASE_ORDER.length`. Here the purposes themselves are
 * compared (`allReleasesOnFile`), so a roster-only purpose filed against the link cannot stand in for one
 * the application needs. The stricter test is the honest one for the office's path, which has no ceremony
 * order to lean on.
 *
 * ⚠ Conditional on `releases_completed_at is null`: never moves a stamp already set, and a race with the
 * applicant's own last signature leaves the first writer's time.
 */
export async function closeReleasesIfAllOnFile(
  admin: SupabaseClient,
  orgId: string,
  invitationId: string,
): Promise<boolean> {
  const { data } = await admin
    .from("driver_authorizations")
    .select("purpose")
    .eq("org_id", orgId)
    .eq("invitation_id", invitationId)
    .is("revokes", null);
  const purposes = ((data ?? []) as Array<{ purpose: string }>).map((r) => r.purpose);
  if (!allReleasesOnFile(purposes)) return false;
  const { error } = await admin
    .from("application_invitations")
    .update({ releases_completed_at: new Date().toISOString() })
    .eq("org_id", orgId)
    .eq("id", invitationId)
    .is("releases_completed_at", null);
  return !error;
}
