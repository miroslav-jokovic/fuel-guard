/**
 * Open cases per category and colour, for the Operations page (OPERATIONS-ORCHESTRATOR-PLAN D-ORC28, D-ORC9; asked
 * for by lane R's ORC-R2 and exported from this module's index rather than read from outside it).
 *
 * The desk's own reads and the desk's own colour: the open rows `readFollowUpRows` lists, the runs behind them read
 * through ops' index (`readCaseRuns`), and each coloured by `caseOf` — the half of a desk line that calls the shared
 * `caseColour`. So a case the desk paints red is counted red here, by the same function on the same row at the same
 * moment; nothing about colour is restated (a stored or second colour rule is what D-ORC9 forbids).
 *
 * ORG-SCOPED: both reads filter `org_id` themselves (the service role bypasses RLS).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { CASE_COLOURS, FOLLOW_UP_CATEGORIES, type CaseColour, type FollowUpCategory } from "@silvicom/shared";
import { readCaseRuns } from "./caseDetail.js";
import { caseOf, readFollowUpRows } from "./lines.js";

export type OpenCaseColours = Record<FollowUpCategory, Record<CaseColour, number>>;

const NO_NAMES: ReadonlyMap<string, string> = new Map();
const NO_CALLS: ReadonlyMap<string, readonly { action: string; at: string }[]> = new Map();

export async function countOpenByColour(admin: SupabaseClient, orgId: string, nowMs: number): Promise<OpenCaseColours> {
  const zero = () => Object.fromEntries(CASE_COLOURS.map((c) => [c, 0])) as Record<CaseColour, number>;
  const out = Object.fromEntries(FOLLOW_UP_CATEGORIES.map((c) => [c, zero()])) as OpenCaseColours;
  const rows = await readFollowUpRows(admin, orgId, { categories: FOLLOW_UP_CATEGORIES, closed: false, mineOf: null });
  const runs = await readCaseRuns(admin, orgId, rows);
  for (const r of rows) {
    const lastAt = new Date(Date.parse(r.last_at)).toISOString();
    out[r.category][caseOf(r, lastAt, nowMs, { names: NO_NAMES, recentCalls: NO_CALLS, runs }).colour] += 1;
  }
  return out;
}
