import type { SupabaseClient } from "@supabase/supabase-js";
import { ASSEMBLY_MAX_PAGES, type CreateAssemblyRequest, type CreateAssemblyResponse } from "@silvicom/shared";
import { fail, type ReaderError } from "./requests.js";

/**
 * `POST /api/documents/assemblies` (D-DR14, 0454): "these pages, in this order, are one document".
 *
 * Two makers reach it from a person. A SENDER names the files they uploaded, in the order they chose; each
 * file contributes all its pages in page order (a two-page PDF and a phone photo make a three-page
 * document). A REVIEWER sends the full new page list of an assembly they edited — unticked, reordered or
 * with a page added from another file — and names the version it replaces. Layer 1's own proposal
 * (`prepare`) is written by the worker, never by this route.
 *
 * The one writer is `document_assembly_create`, which checks every page is this org's (DO017), the list
 * is non-empty and repeats nothing (DO016), the superseded assembly is this org's (DO018) and was not
 * already replaced (23505) — so this file maps those codes rather than re-checking them. What it does
 * check itself is what the function cannot see: that each named FILE is this org's, and that the files'
 * pages together still fit `ASSEMBLY_MAX_PAGES`.
 */

const PG_CODES: Record<string, Pick<ReaderError, "code" | "error">> = {
  DO016: { code: "invalid_assembly", error: "A document needs at least one page, each listed once." },
  DO017: { code: "not_found", error: "A page is not in this organization." },
  DO018: { code: "not_found", error: "That document is not in this organization." },
  "23505": { code: "edited_elsewhere", error: "Someone else changed this document's pages first. Reload it and try again." },
};

/** The sender's files → their pages, files in the order given, each file's pages in page order. */
async function pagesOfSources(admin: SupabaseClient, orgId: string, sourceIds: readonly string[]): Promise<string[] | ReaderError> {
  const { data: sources, error: sErr } = await admin.from("document_sources").select("id, page_count").eq("org_id", orgId).in("id", sourceIds);
  if (sErr) return fail("query_failed", sErr.message);
  if ((sources ?? []).length !== sourceIds.length) return fail("not_found", "A file is not in this organization.");
  const { data, error } = await admin
    .from("document_pages").select("id, source_id, page_number")
    .eq("org_id", orgId).in("source_id", sourceIds);
  if (error) return fail("query_failed", error.message);
  const pages = (data ?? []) as { id: string; source_id: string; page_number: number }[];
  // A source row is written before its pages (intake.ts `sourceStatus`): one still short of its page
  // count is being prepared, and grouping it now would silently drop pages — or, for a one-page photo,
  // reach the function as an empty list and come back as "needs at least one page".
  const short = (sources as { id: string; page_count: number }[])
    .some((src) => pages.filter((p) => p.source_id === src.id).length < src.page_count);
  if (short) return fail("not_ready", "A file is still being prepared. Press Read again in a moment.");
  const rank = new Map(sourceIds.map((id, i) => [id, i]));
  return pages
    .sort((a, b) => rank.get(a.source_id)! - rank.get(b.source_id)! || a.page_number - b.page_number)
    .map((p) => p.id);
}

export async function createAssembly(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  body: CreateAssemblyRequest,
): Promise<CreateAssemblyResponse | ReaderError> {
  const sender = "sourceIds" in body;
  const pages = sender ? await pagesOfSources(admin, orgId, body.sourceIds) : body.pageIds;
  if (!Array.isArray(pages)) return pages;
  if (pages.length > ASSEMBLY_MAX_PAGES) {
    return fail("invalid_assembly", `These files hold ${pages.length} pages; one document holds at most ${ASSEMBLY_MAX_PAGES}.`);
  }
  const { data, error } = await admin.rpc("document_assembly_create", {
    p_org: orgId,
    p_pages: pages,
    p_made_by: sender ? "sender" : "reviewer",
    p_actor: userId,
    p_supersedes: sender ? null : body.supersedes,
  });
  if (error) {
    const known = PG_CODES[(error as { code?: string }).code ?? ""];
    return known ? fail(known.code, known.error) : fail("insert_failed", error.message);
  }
  const row = (Array.isArray(data) ? data[0] : data) as { id: string } | null;
  if (!row?.id) return fail("insert_failed", "The document's pages were not recorded.");
  return { assemblyId: row.id, pageCount: pages.length };
}

/**
 * The sender's assembly of exactly these files, in this order — the one already made, or a new one. A
 * driver's stop scan is assembled by a background job (LOAD-WIZARD-PLAN D-LW1) that can run twice (a
 * lease that expires on a slow-but-alive job, queue plan Q9), and `document_assembly_create` makes a new
 * row every call. Reusing the identical assembly keeps one document per set of pages, so the read that
 * `requestRead({ reuseDone })` finds for it is the read already paid for. A different set of pages (a late
 * page the driver added) is a different document and gets its own assembly, as an office re-upload does.
 */
export async function senderAssemblyFor(
  admin: SupabaseClient,
  orgId: string,
  actor: string,
  sourceIds: readonly string[],
): Promise<CreateAssemblyResponse | ReaderError> {
  const pages = await pagesOfSources(admin, orgId, sourceIds);
  if (!Array.isArray(pages)) return pages;
  const { data: firsts, error } = await admin
    .from("document_assembly_pages").select("assembly_id")
    .eq("org_id", orgId).eq("page_id", pages[0]).eq("position", 1);
  if (error) return fail("query_failed", error.message);
  const candidates = [...new Set(((firsts ?? []) as { assembly_id: string }[]).map((r) => r.assembly_id))];
  if (candidates.length > 0) {
    const { data: senders, error: aErr } = await admin
      .from("document_assemblies").select("id").eq("org_id", orgId).eq("made_by", "sender").in("id", candidates);
    if (aErr) return fail("query_failed", aErr.message);
    const senderIds = ((senders ?? []) as { id: string }[]).map((r) => r.id);
    if (senderIds.length > 0) {
      const { data: rows, error: pErr } = await admin
        .from("document_assembly_pages").select("assembly_id, position, page_id")
        .eq("org_id", orgId).in("assembly_id", senderIds);
      if (pErr) return fail("query_failed", pErr.message);
      const byAssembly = new Map<string, { position: number; page_id: string }[]>();
      for (const r of (rows ?? []) as { assembly_id: string; position: number; page_id: string }[]) {
        byAssembly.set(r.assembly_id, [...(byAssembly.get(r.assembly_id) ?? []), r]);
      }
      for (const [assemblyId, list] of byAssembly) {
        const ordered = [...list].sort((a, b) => a.position - b.position).map((r) => r.page_id);
        if (ordered.length === pages.length && ordered.every((id, i) => id === pages[i])) {
          return { assemblyId, pageCount: pages.length };
        }
      }
    }
  }
  return createAssembly(admin, orgId, actor, { sourceIds: [...sourceIds] });
}
