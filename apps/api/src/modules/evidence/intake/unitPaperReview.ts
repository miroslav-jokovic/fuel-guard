import type { SupabaseClient } from "@supabase/supabase-js";
import {
  compliancePaperBatchSchema,
  fetchAllPaged,
  groupUnitPapers,
  proposeFromRead,
  UNIT_PAPER_GROUPS,
  UNIT_PAPER_KINDS,
  unitPaperItemKey,
  type UnitPaperAcceptRequest,
  type UnitPaperAcceptResponse,
  type UnitPaperGroup,
  type UnitPaperGroupInput,
  type UnitPaperKind,
  type UnitPaperProposal,
  type UnitPaperReviewResponse,
  type UnitPaperRow,
  type UnitSubjectType,
} from "@silvicom/shared";
import { readsOfSources } from "../../document-reading/index.js";
import { listUnitFileFacts } from "../../roster/index.js";
import { insertCertification } from "../compliance.js";
import { papersOwedReview } from "./unitPaperQueue.js";

/**
 * Unit papers to check (UNIT-RECORDS-PLAN UR2). THE FILE THAT DECIDES unit-paper review rows: it turns a
 * finished read into the row's proposal, lists the rows in their groups, and files an accepted row as
 * the certification that cites the paper already on file.
 *
 * ── A READ BECOMES A PROPOSAL ONCE ───────────────────────────────────────────────────────────────
 * A row starts with `read_identifiers = {}`. When the reader finishes, the list call writes the proposal
 * (`proposeFromRead`) and `read_identifiers.read = 'done' | 'failed'`, so a row is read at most once and
 * every later page load is one query over the rows. At most `REFRESH_PER_CALL` rows a call: the backlog's
 * reads finish over an hour, and no page load should carry 1,400 updates.
 *
 * ── ACCEPTING (Q-UR1, Q-UR3: owner 2026-12-01) ──────────────────────────────────────────────────
 * One certification per row, id = the row's id (a retried accept returns the same row — 0685), dated by
 * the person's dates, citing the paper. `insert_certification` keeps the newest-dated record current, so
 * an older paper lands straight in history. `bulk` is the page's "Accept all that agree": every item must
 * be in the `agree` group AND carry the proposal unchanged, else it is refused — a bulk click is a
 * person's word for what they were shown, not a way to file edited dates unseen.
 */

const REFRESH_PER_CALL = 300;

interface ReviewRow {
  id: string;
  source_id: string;
  status: string;
  scope_subject_type: UnitSubjectType;
  scope_subject_id: string;
  proposed_kind: string | null;
  proposed_issued_on: string | null;
  proposed_expires_on: string | null;
  read_identifiers: Record<string, unknown>;
  on_file_document_id: string;
}

const COLUMNS = "id, source_id, status, scope_subject_type, scope_subject_id, proposed_kind, proposed_issued_on, proposed_expires_on, read_identifiers, on_file_document_id";

const asKind = (k: string | null): UnitPaperKind => ((UNIT_PAPER_KINDS as readonly string[]).includes(k ?? "") ? (k as UnitPaperKind) : "registration");
const readState = (r: ReviewRow): "pending" | "done" => (r.read_identifiers?.read ? "done" : "pending");
const proposalOf = (r: ReviewRow): UnitPaperProposal => ({
  kind: asKind(r.proposed_kind),
  issuedOn: r.proposed_issued_on,
  expiresOn: r.proposed_expires_on,
  readKind: typeof r.read_identifiers?.readKind === "string" ? (r.read_identifiers.readKind as string) : null,
});

async function pendingRows(admin: SupabaseClient, orgId: string): Promise<ReviewRow[]> {
  return fetchAllPaged<ReviewRow>((from, to) =>
    admin.from("file_intake_items").select(COLUMNS)
      .eq("org_id", orgId).eq("status", "pending").not("on_file_document_id", "is", null)
      .order("id").range(from, to));
}

/** Write the proposal of every row whose read has finished since the last call. Mutates `rows`. */
async function refreshProposals(admin: SupabaseClient, orgId: string, rows: ReviewRow[]): Promise<void> {
  const unread = rows.filter((r) => readState(r) === "pending").slice(0, REFRESH_PER_CALL);
  if (!unread.length) return;
  const reads = await readsOfSources(admin, orgId, unread.map((r) => r.source_id), "compliance_paper");
  for (const row of unread) {
    const read = reads.get(row.source_id);
    if (!read || (read.status !== "done" && read.status !== "failed")) continue;
    const parsed = read.status === "done" ? compliancePaperBatchSchema.safeParse(read.result) : null;
    const filedKind = asKind(row.proposed_kind);
    const p = proposeFromRead(filedKind, parsed?.success ? parsed.data : null);
    const patch = {
      proposed_kind: p.kind,
      proposed_issued_on: p.issuedOn,
      proposed_expires_on: p.expiresOn,
      read_identifiers: { read: parsed?.success ? "done" : "failed", filedKind, readKind: p.readKind, failureCode: read.failureCode },
    };
    const { error } = await admin.from("file_intake_items").update(patch).eq("org_id", orgId).eq("id", row.id).eq("status", "pending");
    if (error) throw new Error(`file_intake_items: ${error.message}`);
    Object.assign(row, patch);
  }
}

/** McLeod's date per item, and the current record's issue date per item, keyed `${unitId}:${itemKey}`. */
async function comparisons(admin: SupabaseClient, orgId: string) {
  const [tractors, trailers, certs] = await Promise.all([
    listUnitFileFacts(admin, orgId, "tractor"),
    listUnitFileFacts(admin, orgId, "trailer"),
    fetchAllPaged<{ subject_id: string; kind: UnitPaperKind; issued_at: string | null; effective_from: string }>((from, to) =>
      admin.from("certifications").select("subject_id, kind, issued_at, effective_from")
        .eq("org_id", orgId).in("subject_type", ["tractor", "trailer"]).in("kind", [...UNIT_PAPER_KINDS]).is("superseded_by", null)
        .order("id").range(from, to)),
  ]);
  const annual = unitPaperItemKey("annual_inspection");
  const registration = unitPaperItemKey("registration");
  const mcleod = new Map<string, string | null>();
  const units = new Map<string, string>();
  for (const u of [...tractors, ...trailers]) {
    units.set(u.id, u.unitNumber);
    mcleod.set(`${u.id}:${annual}`, u.annualInspectionExpiresAt);
    mcleod.set(`${u.id}:${registration}`, u.registrationExpiresAt);
  }
  const current = new Map<string, string | null>();
  for (const c of certs) current.set(`${c.subject_id}:${unitPaperItemKey(c.kind)}`, c.issued_at ?? c.effective_from);
  return { mcleod, current, units };
}

async function buildReview(admin: SupabaseClient, orgId: string, rows: ReviewRow[]) {
  const { mcleod, current, units } = await comparisons(admin, orgId);
  const inputs: UnitPaperGroupInput[] = rows.map((r) => ({ id: r.id, subjectId: r.scope_subject_id, read: readState(r), proposal: proposalOf(r) }));
  const groups = groupUnitPapers(inputs, current, mcleod);
  return { groups, mcleod, units };
}

export async function listUnitPaperReview(admin: SupabaseClient, orgId: string): Promise<UnitPaperReviewResponse> {
  const rows = await pendingRows(admin, orgId);
  await refreshProposals(admin, orgId, rows);
  const [{ groups, mcleod, units }, owed] = await Promise.all([buildReview(admin, orgId, rows), papersOwedReview(admin, orgId)]);
  const counts = Object.fromEntries(UNIT_PAPER_GROUPS.map((g) => [g, 0])) as Record<UnitPaperGroup, number>;
  const out: UnitPaperRow[] = rows.map((r) => {
    const p = proposalOf(r);
    const group = groups.get(r.id) ?? "reading";
    counts[group] += 1;
    return {
      id: r.id,
      documentId: r.on_file_document_id,
      subjectType: r.scope_subject_type,
      subjectId: r.scope_subject_id,
      unitNumber: units.get(r.scope_subject_id) ?? "—",
      filedKind: asKind(typeof r.read_identifiers?.filedKind === "string" ? (r.read_identifiers.filedKind as string) : r.proposed_kind),
      group,
      kind: p.kind,
      issuedOn: p.issuedOn,
      expiresOn: p.expiresOn,
      readKind: p.readKind,
      mcleodExpiresOn: mcleod.get(`${r.scope_subject_id}:${unitPaperItemKey(p.kind)}`) ?? null,
    };
  });
  out.sort((a, b) => a.unitNumber.localeCompare(b.unitNumber, "en", { numeric: true }) || (b.issuedOn ?? "").localeCompare(a.issuedOn ?? ""));
  return { rows: out, counts, notYetQueued: owed.length };
}

export async function acceptUnitPapers(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  req: UnitPaperAcceptRequest,
  now: () => Date = () => new Date(),
): Promise<UnitPaperAcceptResponse> {
  const rows = await pendingRows(admin, orgId);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const { groups } = req.bulk ? await buildReview(admin, orgId, rows) : { groups: null };
  const res: UnitPaperAcceptResponse = { accepted: [], refused: [] };

  for (const item of req.items) {
    const row = byId.get(item.id);
    if (!row) { res.refused.push({ id: item.id, reason: "Not waiting for review — already accepted, set aside, or not a paper on file." }); continue; }
    const p = proposalOf(row);
    const changed = item.kind !== p.kind || item.issuedOn !== p.issuedOn || item.expiresOn !== p.expiresOn;
    if (groups && (groups.get(row.id) !== "agree" || changed)) {
      res.refused.push({ id: item.id, reason: "Only papers that agree with McLeod, as proposed, are accepted all at once." });
      continue;
    }
    if (unitPaperItemKey(item.kind) !== unitPaperItemKey(asKind(row.proposed_kind))) {
      res.refused.push({ id: item.id, reason: "A paper can be dated as another kind of the same item only." });
      continue;
    }
    const cert = await insertCertification(admin, orgId, userId, {
      id: row.id,
      subjectType: row.scope_subject_type,
      subjectId: row.scope_subject_id,
      kind: item.kind,
      issuedAt: item.issuedOn,
      effectiveFrom: item.issuedOn,
      expiresAt: item.expiresOn,
      documentId: row.on_file_document_id,
      notes: "Dated from the paper on file.",
    });
    if ("code" in cert) { res.refused.push({ id: item.id, reason: cert.error }); continue; }
    const { error } = await admin.from("file_intake_items").update({
      status: "filed",
      decided_by: userId,
      decided_at: now().toISOString(),
      changed,
      filed_document_id: row.on_file_document_id,
      filed_certification_ids: [cert.id],
    }).eq("org_id", orgId).eq("id", row.id).eq("status", "pending");
    if (error) { res.refused.push({ id: item.id, reason: error.message }); continue; }
    res.accepted.push(item.id);
  }
  return res;
}

export async function discardUnitPaper(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  itemId: string,
  now: () => Date = () => new Date(),
): Promise<{ ok: true } | { code: "not_found"; error: string }> {
  const { data, error } = await admin.from("file_intake_items").update({
    status: "discarded",
    decided_by: userId,
    decided_at: now().toISOString(),
    changed: false,
  }).eq("org_id", orgId).eq("id", itemId).eq("status", "pending").not("on_file_document_id", "is", null).select("id");
  if (error) throw new Error(`file_intake_items: ${error.message}`);
  if (!(data ?? []).length) return { code: "not_found", error: "That paper is not waiting for review." };
  return { ok: true };
}
