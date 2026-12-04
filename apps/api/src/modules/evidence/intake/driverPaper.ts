import type { SupabaseClient } from "@supabase/supabase-js";
import { PDFDocument } from "pdf-lib";
import type { DriverDocumentKind } from "@silvicom/shared";
import { DOCUMENT_BUCKET } from "../../document-reading/index.js";

/**
 * A driver's own paper from the app (DRIVER-APP-ENTERPRISE-PLAN S8g, Q-DA4 ruled 2026-12-04) as a row of paper
 * intake's review queue (`file_intake_items`, 0505 — D-UF8, "the AI proposes, a person files").
 *
 * ── THE ROW ──────────────────────────────────────────────────────────────────────────────────────
 * Scoped to the driver (`scope_subject_*`, basis `scope`): who sent it is known, not guessed. The driver's own word
 * is the proposed kind. One photo = one page = one paper, so pages are 1–1 and 0573's (source, first page) index makes
 * a second row for the same photo impossible. The row's id is the outbox record's, so a resend finds it.
 * `batch_id` is that id too: each paper the drivers send is its own small batch, which keeps the drawer's per-batch
 * view working; the office's list of everything drivers sent is DOC2's.
 *
 * ── FILING IT ────────────────────────────────────────────────────────────────────────────────────
 * A stack's paper is cut from the stack's PDF (`paperIntakeFiling.ts`). A driver's photo has no stack: its page is the
 * reader's stored original (`document_pages.original_path`, PNG), placed on one PDF page at its own size, so the
 * DQ file holds a PDF like every other filed paper.
 */
export async function queueDriverPaper(
  admin: SupabaseClient,
  orgId: string,
  input: { itemId: string; sourceId: string; driverId: string; kind: DriverDocumentKind },
): Promise<{ stored: "new" | "duplicate" }> {
  const { error } = await admin.from("file_intake_items").insert({
    id: input.itemId,
    org_id: orgId,
    batch_id: input.itemId,
    source_id: input.sourceId,
    page_from: 1,
    page_to: 1,
    scope_subject_type: "driver",
    scope_subject_id: input.driverId,
    proposed_subject_type: "driver",
    proposed_subject_id: input.driverId,
    proposed_kind: input.kind,
    match_basis: "scope",
  });
  if (!error) return { stored: "new" };
  // The same outbox record again (primary key), or the same photo sent under another (0573's index).
  if (error.code === "23505") return { stored: "duplicate" };
  throw new Error(`file_intake_items: ${error.message}`);
}

/** The photo's page as a one-page PDF, or null when the source is not a driver's scan (or not read in yet). */
export async function driverPaperPdf(admin: SupabaseClient, orgId: string, sourceId: string): Promise<Buffer | null> {
  const src = await admin.from("document_sources").select("id, origin").eq("org_id", orgId).eq("id", sourceId).maybeSingle();
  if (src.error) throw new Error(`document_sources: ${src.error.message}`);
  if (!src.data || (src.data as { origin: string }).origin !== "driver_scan") return null;
  const page = await admin
    .from("document_pages")
    .select("original_path")
    .eq("org_id", orgId)
    .eq("source_id", sourceId)
    .eq("page_number", 1)
    .maybeSingle();
  if (page.error) throw new Error(`document_pages: ${page.error.message}`);
  if (!page.data) return null;
  const download = await admin.storage.from(DOCUMENT_BUCKET).download((page.data as { original_path: string }).original_path);
  if (download.error || !download.data) throw new Error("The driver's photo could not be read back.");
  const pdf = await PDFDocument.create();
  const png = await pdf.embedPng(Buffer.from(await download.data.arrayBuffer()));
  pdf.addPage([png.width, png.height]).drawImage(png, { x: 0, y: 0, width: png.width, height: png.height });
  return Buffer.from(await pdf.save());
}
