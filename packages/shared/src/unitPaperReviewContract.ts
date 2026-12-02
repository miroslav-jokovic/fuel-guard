import { z } from "zod";
import { nextInspectionDueDate } from "./annualInspectionContract.js";
import type { CompliancePaperBatch } from "./compliancePaperContract.js";
import { EQUIPMENT_ITEMS, type UnitSubjectType } from "./equipmentFileCatalogue.js";
import { parsePrintedDate } from "./printedDate.js";
import { recordId } from "./recordId.js";

/**
 * Unit papers to check (UNIT-RECORDS-PLAN UR1/UR2, D-UR2). A truck or trailer paper that is ON FILE but has
 * no record behind it — the 1,359 imported from McLeod on 2026-10-20 — is read by the document reader
 * (`compliance_paper`), and a person accepts or corrects the dates it proposes. Accepting writes the
 * certification that cites the paper; nothing here writes a date without a person (Q-UF2).
 *
 * ── WHAT IS DECIDED HERE, AND WHY IN SHARED ─────────────────────────────────────────────────────
 * Which paper the reader's answer is about, what dates it proposes, and which GROUP the row falls in — the
 * page draws the groups and the API's bulk accept refuses anything outside "agree", so both must read one
 * rule. Pure: no clock, no I/O.
 *
 * ── THE GROUPS (Q-UR1, owner 2026-12-01: bulk accept only where the reader and McLeod agree) ────────
 *   reading    the reader has not finished.
 *   unread     it finished with no usable date (failed, or no date printed) — a person dates it by hand.
 *   history    an OLDER paper: the unit holds a later-dated paper or record for the same item. McLeod only
 *              knows the latest, so nothing checks it; a person accepts it, and 0685 files it straight into
 *              history.
 *   agree      the newest paper of its item, and its expiry equals McLeod's date for the unit.
 *   disagree   the newest paper, and McLeod says another date — or has none to compare with.
 * Only `agree` may be accepted in bulk.
 */

/** The dated unit papers this review covers: every unit item recorded by a certification with an expiry. */
export const UNIT_PAPER_KINDS = ["annual_inspection", "registration", "irp"] as const;
export type UnitPaperKind = (typeof UNIT_PAPER_KINDS)[number];
const isUnitPaperKind = (k: string | null | undefined): k is UnitPaperKind => (UNIT_PAPER_KINDS as readonly string[]).includes(k ?? "");

export const UNIT_PAPER_KIND_LABELS: Record<UnitPaperKind, string> = {
  annual_inspection: "Annual inspection",
  registration: "Registration",
  irp: "IRP cab card",
};

/**
 * The file item a paper kind proves, READ from the catalogue (`evidenceKinds`) rather than restated: a
 * registration and an IRP cab card both prove "Registration", so they are one item's history.
 */
export function unitPaperItemKey(kind: UnitPaperKind): string {
  const item = EQUIPMENT_ITEMS.find((i) => i.evidenceKinds.includes(kind));
  if (!item) throw new Error(`No equipment item is proved by ${kind}`);
  return item.key;
}

/** The kinds that prove the same item as `kind` — the papers the reader's answer may be about. */
function sameItemKinds(kind: UnitPaperKind): UnitPaperKind[] {
  const key = unitPaperItemKey(kind);
  return UNIT_PAPER_KINDS.filter((k) => unitPaperItemKey(k) === key);
}

export interface UnitPaperProposal {
  kind: UnitPaperKind;
  issuedOn: string | null;
  expiresOn: string | null;
  /** What the reader called the paper, when it differs from the kind the import filed it as. */
  readKind: string | null;
}

/**
 * The reader's answer, turned into a proposal for the paper on file.
 *
 * The paper the answer is about is the first one the reader found of the same ITEM as the filed kind; the
 * import's kind came from a file name and a comment, the reader's from the page, so a cab card filed as
 * "registration" is proposed as `irp` — the same item, the truer kind. A reader that found only papers of
 * another item proposes nothing (the row is `unread`): moving a paper between items is a person's call.
 *
 * An annual's expiry is never the printed one: §396.17 makes it twelve months from the inspection, the
 * rule the 360 finalize applies (`nextInspectionDueDate`), so the two sources date the same way.
 */
export function proposeFromRead(filedKind: UnitPaperKind, batch: CompliancePaperBatch | null): UnitPaperProposal {
  const none: UnitPaperProposal = { kind: filedKind, issuedOn: null, expiresOn: null, readKind: null };
  if (!batch) return none;
  const kinds = sameItemKinds(filedKind);
  const paper = batch.papers.find((p) => isUnitPaperKind(p.kind) && kinds.includes(p.kind))
    ?? (batch.papers.length === 1 && batch.papers[0]!.kind === null ? batch.papers[0] : undefined);
  if (!paper) return { ...none, readKind: batch.papers[0]?.kind ?? null };
  const kind = isUnitPaperKind(paper.kind) ? paper.kind : filedKind;
  const issuedOn = parsePrintedDate(paper.issuedOn);
  const expiresOn = kind === "annual_inspection"
    ? (issuedOn ? nextInspectionDueDate(issuedOn) : null)
    : parsePrintedDate(paper.expiresOn);
  return { kind, issuedOn, expiresOn, readKind: paper.kind !== filedKind ? paper.kind : null };
}

export const UNIT_PAPER_GROUPS = ["agree", "disagree", "history", "unread", "reading"] as const;
export type UnitPaperGroup = (typeof UNIT_PAPER_GROUPS)[number];

export const UNIT_PAPER_GROUP_LABELS: Record<UnitPaperGroup, string> = {
  agree: "Paper and McLeod agree",
  disagree: "Paper and McLeod differ",
  history: "Older papers",
  unread: "Date not read",
  reading: "Being read",
};

export interface UnitPaperGroupInput {
  id: string;
  subjectId: string;
  read: "pending" | "done";
  proposal: UnitPaperProposal;
}

/**
 * Each row's group. `currentIssued` is the issue date of the unit's current record per item
 * (`${subjectId}:${itemKey}`), `mcleod` McLeod's date per item the same way (annual → its derived expiry,
 * registration → `registration_expires_at`).
 *
 * "Newest" is the paper's issue date against every OTHER paper of the item on the unit and the current
 * record; a tie is not older. An undated sibling cannot outrank anybody.
 */
export function groupUnitPapers(
  rows: readonly UnitPaperGroupInput[],
  currentIssued: ReadonlyMap<string, string | null>,
  mcleod: ReadonlyMap<string, string | null>,
): Map<string, UnitPaperGroup> {
  const latestBy = new Map<string, string>();
  const bump = (key: string, date: string | null | undefined) => {
    if (date && date > (latestBy.get(key) ?? "")) latestBy.set(key, date);
  };
  for (const [key, date] of currentIssued) bump(key, date);
  for (const r of rows) if (r.read === "done") bump(`${r.subjectId}:${unitPaperItemKey(r.proposal.kind)}`, r.proposal.issuedOn);

  const out = new Map<string, UnitPaperGroup>();
  for (const r of rows) {
    if (r.read === "pending") { out.set(r.id, "reading"); continue; }
    const p = r.proposal;
    if (!p.issuedOn || !p.expiresOn) { out.set(r.id, "unread"); continue; }
    const key = `${r.subjectId}:${unitPaperItemKey(p.kind)}`;
    if (p.issuedOn < (latestBy.get(key) ?? "")) { out.set(r.id, "history"); continue; }
    const theirs = mcleod.get(key) ?? null;
    out.set(r.id, theirs !== null && theirs === p.expiresOn ? "agree" : "disagree");
  }
  return out;
}

// ── wire ────────────────────────────────────────────────────────────────────────────────────────

export interface UnitPaperRow {
  id: string;
  documentId: string;
  subjectType: UnitSubjectType;
  subjectId: string;
  unitNumber: string;
  /** The kind the paper was filed as. */
  filedKind: UnitPaperKind;
  group: UnitPaperGroup;
  kind: UnitPaperKind;
  issuedOn: string | null;
  expiresOn: string | null;
  readKind: string | null;
  /** McLeod's date for the same item on the unit, for the comparison column. */
  mcleodExpiresOn: string | null;
}

export interface UnitPaperReviewResponse {
  rows: UnitPaperRow[];
  counts: Record<UnitPaperGroup, number>;
  /** Papers on file with neither a record nor a review row yet — "Read the papers on file" queues them. */
  notYetQueued: number;
}

const dateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected a date as YYYY-MM-DD");

export const unitPaperAcceptSchema = z.object({
  items: z
    .array(z.object({
      id: recordId(),
      kind: z.enum(UNIT_PAPER_KINDS),
      issuedOn: dateSchema,
      expiresOn: dateSchema,
    }))
    .min(1)
    .max(500),
  /** `agree` = the page's "Accept all that agree": the API refuses any item not in that group. */
  bulk: z.boolean().default(false),
});
export type UnitPaperAcceptRequest = z.infer<typeof unitPaperAcceptSchema>;

export interface UnitPaperAcceptResponse {
  accepted: string[];
  refused: Array<{ id: string; reason: string }>;
}

export const unitPaperDiscardSchema = z.object({
  reason: z.string().trim().min(1).max(300),
});
export type UnitPaperDiscardRequest = z.infer<typeof unitPaperDiscardSchema>;
