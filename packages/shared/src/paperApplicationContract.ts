import { z } from "zod";
import { HIRING_EVIDENCE_EARLIEST } from "./hiringEvidence.js";
import { recordId } from "./recordId.js";

/**
 * The applicant's §391.21 application, signed in ink and scanned in the office (ADD-AND-SEND-PLAN.md AS-5,
 * D-AS3, D-AS6, D-AS14).
 *
 * ── WHAT ONE UPLOAD WRITES, AND WHY THREE ROWS ────────────────────────────────────────────────
 * The owner (2026-11-30): a paper application is a scan, and the scan marks the application done. It has
 * three readers, and each already reads its own evidence:
 *   · `documents` (kind `employment_application`) — the bytes, the hash, who uploaded them;
 *   · `qualification_records` (kind `employment_application`, `detail.source = 'paper'`) citing it — what
 *     the DQ file's §391.51(b)(1) item reads (`dqCatalogue.ts`), exactly as the signed PDF's filing does;
 *   · `application_invitations.paper_application_*` (0671) — what the hiring checklist and the applicant's
 *     link read, because they are about THIS hire, and a driver re-hired years later holds an old record.
 * One act, one scan; none of the three restates another.
 *
 * ── WHY NOT THE GENERIC COMPLIANCE DOOR ──────────────────────────────────────────────────────
 * `employment_application` is `CEREMONY_OWNED_KINDS`: `POST /api/compliance/qualification-records` refuses
 * a TYPED application record, and keeps refusing it — a typed row cites no paper. This door files only a
 * record citing a scan the same request registered, under the recruitment section (a recruiter is
 * `roster: view` and could not reach the compliance doors at all).
 *
 * Step one, the scan's registration, is `hiringEvidenceUploadSchema` — the same four fields.
 */
export const paperApplicationFileSchema = z.object({
  /** The scan registered and uploaded through this door's `/document` step. */
  document_id: recordId(),
  /** The date the applicant signed, as written on the paper — not the day it was scanned. */
  signed_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a date as YYYY-MM-DD"),
});
export type PaperApplicationFiling = z.infer<typeof paperApplicationFileSchema>;

/**
 * Whether the signing date can be filed, in words, or null. `today` is the carrier's day, passed in so the
 * rule is testable at any hour. The floor is `HIRING_EVIDENCE_EARLIEST`'s digit-slip guard, not a rule.
 */
export function paperApplicationDateIssue(signedOn: string, today: string): string | null {
  if (signedOn > today) return "The signing date is after today. Use the date written on the paper.";
  if (signedOn < HIRING_EVIDENCE_EARLIEST) return "That signing date looks mistyped.";
  return null;
}
