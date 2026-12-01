import { callerCanView, canReadRestrictedKind, type SectionClaim } from "./auth.js";
import { COMPLIANCE_DOCUMENT_SUBJECT_TYPES } from "./complianceContract.js";
import type { UserRole } from "./constants.js";
import { fileSectionFor } from "./fileSections.js";
import { canSeePaperImage } from "./identityPaperImages.js";
import type { PermissionGrants } from "./rolePermissions.js";

/**
 * May this caller download this paper — and if not, the refusal the download route sends (2026-12-01).
 *
 * ── WHY ONE FUNCTION ─────────────────────────────────────────────────────────────────────────────
 * `GET /api/compliance/documents/:id/download` asked four things in a row: the subject is a file this
 * route serves (a roadside inspection's paper is `safety`'s, D-IC12), the caller may view the paper's
 * section (`fileSectionFor`, D-UF5), a restricted kind (drug and alcohol testing, investigation history)
 * needs the restricted read (Phase G), and an SSN-card or passport picture needs its named permission
 * (Q-WF4b). Ask 360's `find_documents` must list exactly the papers that route would hand over — a paper
 * it names but the route refuses is a dead button, and one it hides that the route would serve is a gap.
 * So the four questions live here once, the route answers with what this returns, and the tool keeps a
 * paper only when this returns null.
 *
 * Pure: the grants are the org's, read by the caller once per request (`loadPermissionGrants`).
 */
export interface DocumentDownloadRefusal {
  status: 403 | 404;
  code: "forbidden" | "not_found";
  message: string;
}

export function documentDownloadRefusal(
  caller: { role: UserRole | null | undefined; claim: SectionClaim | null | undefined; grants: PermissionGrants },
  doc: { subjectType: string; kind: string },
): DocumentDownloadRefusal | null {
  if (!(COMPLIANCE_DOCUMENT_SUBJECT_TYPES as readonly string[]).includes(doc.subjectType)) {
    return { status: 404, code: "not_found", message: "That document is not on file." };
  }
  if (!callerCanView(caller.role, fileSectionFor(doc.subjectType, doc.kind), caller.claim)) {
    return { status: 403, code: "forbidden", message: "You do not have access to this file." };
  }
  if (!canReadRestrictedKind(doc.kind, caller.role)) {
    return { status: 403, code: "forbidden", message: "Downloading restricted records requires a safety manager or admin." };
  }
  if (!canSeePaperImage(doc.kind, caller.role, caller.grants)) {
    return {
      status: 403,
      code: "forbidden",
      message: "Your role cannot open SSN-card or passport pictures. An administrator can change that in Settings → Permissions.",
    };
  }
  return null;
}
