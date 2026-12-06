import type { SupabaseClient } from "@supabase/supabase-js";
import { RECORD_SEARCH_LIMIT, recordSearchPattern, recordSearchTerm, type LoadSearchHit } from "@silvicom/shared";
import { one, type Join } from "./shared.js";

/**
 * Loads whose number contains the term — the ⌘K palette's load half (SIDEBAR-REDESIGN-PLAN.md D-SB8).
 *
 * Its own small read rather than the board's: `listLoads` pages through every load the org has, with
 * stops, dispatches and dispatcher names, which is the right price for the board and the wrong one for
 * a keystroke. This asks for five rows by `ref` and the two names a person recognises a load by.
 *
 * Newest first, because a number typed from memory is nearly always this week's load; a load number
 * McLeod reused years apart would otherwise surface its oldest holder.
 *
 * ── AND THE NUMBER TYPED EXACTLY, ASKED FOR ON ITS OWN (D-SB10, 2026-12-06) ─────────────────────
 * "The newest five that contain the term" can leave out the one load whose number IS the term: type
 * 5512 in a week with five newer loads numbered 55120…55124 and load 5512 is not offered. A second read
 * asks for the number whole (`ilike` without wildcards is a case-insensitive equality — the term cannot
 * carry a `%` or `_`, `recordSearchTerm` cut them) and its rows lead the answer. Both reads are capped
 * at five, and so is the answer.
 *
 * The service role bypasses RLS, so the org filter here is the whole boundary, not a second lock — on
 * BOTH reads.
 */
const COLUMNS = "id, ref, customer_name, created_at, drivers(full_name)";

export async function searchLoads(admin: SupabaseClient, orgId: string, raw: string): Promise<LoadSearchHit[]> {
  const term = recordSearchTerm(raw);
  if (!term) return [];
  const read = (ref: string) =>
    admin
      .from("loads")
      .select(COLUMNS)
      .eq("org_id", orgId)
      .ilike("ref", ref)
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .limit(RECORD_SEARCH_LIMIT);
  const [exact, near] = await Promise.all([read(term), read(recordSearchPattern(term))]);
  if (exact.error) throw new Error(exact.error.message);
  if (near.error) throw new Error(near.error.message);

  const rows = [...(exact.data ?? []), ...(near.data ?? [])] as unknown as (Record<string, unknown> & { drivers: Join })[];
  const seen = new Set<string>();
  const hits: LoadSearchHit[] = [];
  for (const r of rows) {
    const id = String(r.id);
    if (seen.has(id)) continue;
    seen.add(id);
    hits.push({
      id,
      ref: String(r.ref ?? ""),
      customer_name: (r.customer_name as string | null) ?? null,
      driver_name: one(r.drivers)?.full_name ?? null,
    });
  }
  return hits.slice(0, RECORD_SEARCH_LIMIT);
}
