import type { SupabaseClient } from "@supabase/supabase-js";
import { compliancePaperBatchSchema, type DriverSentPaperDto, type DriverSentPapersResponse } from "@silvicom/shared";
import { chunks } from "../../../lib/paging.js";
import { DOCUMENT_BUCKET } from "../../document-reading/index.js";
import { itemsForPiece } from "./paperIntakeItems.js";
import { driverNames } from "./paperIntakeBatch.js";

/**
 * Safety's "Sent by drivers" list (DRIVER-APP-ENTERPRISE-PLAN DOC2, Q-DA4 2026-12-04): the med card and CDL photos
 * drivers sent, each one `file_intake_items` row waiting for a person (DOC1, `driverPaper.ts`).
 *
 * ── WHICH ROWS ──────────────────────────────────────────────────────────────────────────────────
 * Pending rows whose reader source is a driver's scan (`document_sources.origin = 'driver_scan'`). The origin is the
 * fact; the row's own shape (scoped to a driver, one page) is shared with a cover-sheeted stack's piece, so it is
 * not used to tell the two apart. The pending queue is small by construction (one row per paper awaiting a
 * person; 0 rows in production on 2026-12-04), so it is read whole, capped.
 *
 * ── THE READ'S PROPOSAL ─────────────────────────────────────────────────────────────────────────
 * The row is made when the driver presses Send, before the reader has looked (DOC1), so it carries only the driver's
 * word: whose paper and which. The first list after the read finishes folds the read onto the row — dates, printed
 * title, or "could not read" — through `itemsForPiece`, the function that makes a scanned piece's rows, so a photo
 * and a scan propose dates by one rule (an annual's derived expiry included). The kind stays the driver's: they
 * chose it on purpose and the reviewer corrects it in the drawer if it is wrong. A row the reader has not finished
 * stays `reading` and is folded on a later list. Folding is an UPDATE of a still-pending row, never of a decided one.
 */
const PROFILE = "compliance_paper" as const;
const CAP = 200;

type Row = {
  id: string; source_id: string; proposed_subject_id: string | null; proposed_kind: string | null;
  proposed_issued_on: string | null; proposed_expires_on: string | null; read_identifiers: Record<string, unknown>;
  status: DriverSentPaperDto["status"]; created_at: string;
};

const folded = (r: Row): boolean => Object.keys(r.read_identifiers ?? {}).length > 0;

async function driverScanSources(admin: SupabaseClient, orgId: string, sourceIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunks([...new Set(sourceIds)])) {
    const { data, error } = await admin.from("document_sources").select("id").eq("org_id", orgId).eq("origin", "driver_scan").in("id", part);
    if (error) throw new Error(`document_sources: ${error.message}`);
    for (const s of (data ?? []) as Array<{ id: string }>) out.add(s.id);
  }
  return out;
}

/** Fold a finished read onto the row. Returns the row as it now stands; unchanged while the read is still running. */
async function foldRead(admin: SupabaseClient, orgId: string, row: Row): Promise<Row> {
  const { data, error } = await admin
    .from("document_reads").select("status, result")
    .eq("org_id", orgId).eq("source_id", row.source_id).eq("profile", PROFILE)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`document_reads: ${error.message}`);
  const read = data as { status: string; result: unknown } | null;
  if (!read || (read.status !== "done" && read.status !== "failed")) return row;

  const parsed = read.status === "done" ? compliancePaperBatchSchema.safeParse(read.result) : null;
  const papers = parsed?.success ? parsed.data.papers : null;
  const part = { part_index: 0, subject_type: "driver" as const, subject_id: row.proposed_subject_id, driver_id: null, stack_pages: [1], sha256: "" };
  const proposal = itemsForPiece({ orgId, batchId: row.id, sourceId: row.source_id, part }, papers, { drivers: [], units: [] })[0]!;
  const patch = {
    proposed_issued_on: proposal.proposed_issued_on as string | null,
    proposed_expires_on: proposal.proposed_expires_on as string | null,
    read_identifiers: proposal.read_identifiers as Record<string, unknown>,
  };
  const upd = await admin.from("file_intake_items").update(patch).eq("org_id", orgId).eq("id", row.id).eq("status", "pending");
  if (upd.error) throw new Error(`file_intake_items: ${upd.error.message}`);
  return { ...row, ...patch };
}

export async function listDriverPapers(admin: SupabaseClient, orgId: string): Promise<DriverSentPapersResponse> {
  const { data, error } = await admin
    .from("file_intake_items")
    .select("id, source_id, proposed_subject_id, proposed_kind, proposed_issued_on, proposed_expires_on, read_identifiers, status, created_at")
    .eq("org_id", orgId)
    .eq("status", "pending")
    .eq("scope_subject_type", "driver")
    .order("created_at", { ascending: false })
    .limit(CAP);
  if (error) throw new Error(`file_intake_items: ${error.message}`);
  const pending = (data ?? []) as Row[];
  if (!pending.length) return { items: [] };

  const fromDrivers = await driverScanSources(admin, orgId, pending.map((r) => r.source_id));
  const rows: Row[] = [];
  for (const r of pending.filter((x) => fromDrivers.has(x.source_id))) rows.push(folded(r) ? r : await foldRead(admin, orgId, r));

  const names = await driverNames(admin, orgId, rows.flatMap((r) => (r.proposed_subject_id ? [r.proposed_subject_id] : [])));
  return {
    items: rows.map((r) => ({
      id: r.id,
      driverId: r.proposed_subject_id,
      driverName: r.proposed_subject_id ? (names.get(r.proposed_subject_id) ?? null) : null,
      kind: r.proposed_kind,
      issuedOn: r.proposed_issued_on,
      expiresOn: r.proposed_expires_on,
      title: typeof r.read_identifiers?.title === "string" ? r.read_identifiers.title : null,
      unread: r.read_identifiers?.unread === true,
      status: r.status,
      sentAt: r.created_at,
      reading: !folded(r),
    })),
  };
}

/** A five-minute signed URL to the photo a driver's row was made from (its page one, as the reader stored it). Null when none. */
export async function driverPaperPhotoUrl(admin: SupabaseClient, orgId: string, itemId: string): Promise<string | null> {
  const item = await admin.from("file_intake_items").select("source_id").eq("org_id", orgId).eq("id", itemId).maybeSingle();
  if (item.error) throw new Error(`file_intake_items: ${item.error.message}`);
  const sourceId = (item.data as { source_id: string } | null)?.source_id;
  if (!sourceId || !(await driverScanSources(admin, orgId, [sourceId])).has(sourceId)) return null;
  const page = await admin
    .from("document_pages").select("original_path").eq("org_id", orgId).eq("source_id", sourceId).eq("page_number", 1).maybeSingle();
  if (page.error) throw new Error(`document_pages: ${page.error.message}`);
  const path = (page.data as { original_path: string | null } | null)?.original_path;
  if (!path) return null;
  const signed = await admin.storage.from(DOCUMENT_BUCKET).createSignedUrl(path, 300);
  if (signed.error || !signed.data) throw new Error(`sign: ${signed.error?.message ?? "no url"}`);
  return signed.data.signedUrl;
}
