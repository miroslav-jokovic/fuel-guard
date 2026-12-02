import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPaged, IN_SERVICE_VEHICLE_STATUSES, UNIT_PAPER_KINDS, type UnitPaperKind, type UnitSubjectType } from "@silvicom/shared";
import { derivedUuid } from "../../../lib/derivedUuid.js";
import { listUnitFileFacts } from "../../roster/index.js";
import { downloadDocumentBytes, type DocumentBytes } from "../documentBytes.js";

/**
 * Hand every truck and trailer paper that is ON FILE with no record behind it to the document reader, and
 * open a review row for it (UNIT-RECORDS-PLAN UR1, D-UR2). ONE OF TWO FILES THAT WRITE `file_intake_items`
 * for unit papers; `unitPaperReview.ts` decides the rows.
 *
 * ── WHICH PAPERS ─────────────────────────────────────────────────────────────────────────────────
 * Originals of a dated unit kind (`UNIT_PAPER_KINDS`) on an IN-SERVICE truck or trailer that no
 * certification cites and no review row names (0686's `on_file_document_id`). Measured 2026-12-01: the
 * McLeod import's 1,359, less the units since sold. A sold truck's papers stay on its file as papers: its
 * dates no longer drive anything, and reading them would be model spend for a list nobody works.
 *
 * ── HOW ──────────────────────────────────────────────────────────────────────────────────────────
 * Per paper: the bytes through `downloadDocumentBytes` (hash-checked against what was filed), handed to
 * the reader by `queueRead` (`intakeStoredBytes`, the `compliance_paper` profile — the reader's own queue
 * does the reading), then the row, written LAST: a run that dies between the two hands the same bytes
 * over again, which the reader folds into the same source by sha256 at the cost of a queue job. The row's
 * unique index (0686) makes a repeat insert the answer, not an error.
 *
 * ── HOW LONG ─────────────────────────────────────────────────────────────────────────────────────
 * Until `deadline`. The job (`unit_paper_propose`) runs a few minutes and queues its own continuation
 * while papers remain, so one click on the review page reaches the whole backlog without one job holding
 * a worker for half an hour.
 */

export interface ProposeDeps {
  queueRead: (bytes: Buffer) => Promise<{ ok: true; sourceId: string } | { ok: false; error: string }>;
  download?: (admin: SupabaseClient, orgId: string, documentId: string) => Promise<DocumentBytes>;
  now?: () => number;
}

export interface ProposeTally {
  queued: number;
  /** Papers still owed a review row after this run. */
  remaining: number;
  skipped: Partial<Record<"not_uploaded" | "hash_mismatch" | "not_found" | "query_failed" | "read_refused", number>>;
}

interface PaperRow { id: string; subject_type: UnitSubjectType; subject_id: string; kind: UnitPaperKind; created_at: string }

/** The one batch every unit-paper review row of an org sits in — the review is not an upload. */
export const unitPaperBatchId = (orgId: string): string => derivedUuid(`unit-paper-review:${orgId}`);

/** Every paper owed a review row, oldest first. Exported for the review page's "not yet read" count. */
export async function papersOwedReview(admin: SupabaseClient, orgId: string): Promise<PaperRow[]> {
  const [tractors, trailers, papers, cited, reviewed] = await Promise.all([
    listUnitFileFacts(admin, orgId, "tractor"),
    listUnitFileFacts(admin, orgId, "trailer"),
    fetchAllPaged<PaperRow>((from, to) =>
      admin.from("documents").select("id, subject_type, subject_id, kind, created_at")
        .eq("org_id", orgId).in("subject_type", ["tractor", "trailer"]).in("kind", [...UNIT_PAPER_KINDS]).eq("variant", "original")
        .order("created_at").order("id").range(from, to)),
    fetchAllPaged<{ document_id: string }>((from, to) =>
      admin.from("certifications").select("document_id")
        .eq("org_id", orgId).in("subject_type", ["tractor", "trailer"]).not("document_id", "is", null)
        .order("id").range(from, to)),
    fetchAllPaged<{ on_file_document_id: string }>((from, to) =>
      admin.from("file_intake_items").select("on_file_document_id")
        .eq("org_id", orgId).not("on_file_document_id", "is", null)
        .order("id").range(from, to)),
  ]);
  const inService = new Set<string>(IN_SERVICE_VEHICLE_STATUSES);
  const live = new Set([...tractors, ...trailers].filter((u) => inService.has(u.status)).map((u) => u.id));
  const taken = new Set([...cited.map((c) => c.document_id), ...reviewed.map((r) => r.on_file_document_id)]);
  return papers.filter((p) => live.has(p.subject_id) && !taken.has(p.id));
}

export async function proposeOnFilePapers(
  admin: SupabaseClient,
  orgId: string,
  deadlineMs: number,
  deps: ProposeDeps,
): Promise<ProposeTally> {
  const now = deps.now ?? Date.now;
  const download = deps.download ?? downloadDocumentBytes;
  const owed = await papersOwedReview(admin, orgId);
  const tally: ProposeTally = { queued: 0, remaining: owed.length, skipped: {} };
  const skip = (k: keyof ProposeTally["skipped"]) => { tally.skipped[k] = (tally.skipped[k] ?? 0) + 1; };
  const batchId = unitPaperBatchId(orgId);

  for (const paper of owed) {
    if (now() >= deadlineMs) break;
    const bytes = await download(admin, orgId, paper.id);
    if (!bytes.ok) { skip(bytes.code); continue; }
    const queued = await deps.queueRead(bytes.bytes);
    if (!queued.ok) { skip("read_refused"); continue; }
    const ins = await admin.from("file_intake_items").insert({
      org_id: orgId,
      batch_id: batchId,
      source_id: queued.sourceId,
      scope_subject_type: paper.subject_type,
      scope_subject_id: paper.subject_id,
      proposed_subject_type: paper.subject_type,
      proposed_subject_id: paper.subject_id,
      proposed_kind: paper.kind,
      match_basis: "scope",
      on_file_document_id: paper.id,
    });
    // 0686's index: another run opened this paper's row a moment ago — the answer we wanted.
    if (ins.error && ins.error.code !== "23505") throw new Error(`file_intake_items: ${ins.error.message}`);
    tally.queued += 1;
    tally.remaining -= 1;
  }
  return tally;
}
