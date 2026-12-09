/**
 * The org's DVIR defect types, id → label (REPAIR-SEARCH-PLAN §6.2, RW-S1c), so a `dvir_open` warning's
 * `detail.defectTypeId` (warningRows.ts `defectRow`) can be turned into a chip by `suggestChips` (shared
 * `roadRepair/chipSignals.ts`). `/defects/stream` carries the id only — verified against the live spec 2026-12-09:
 * no label field on a defect — and the ids are the org's own, which is why the chip table keys on the label.
 *
 * `GET /defect-types` (scope "Read Defect Types", limit ≤ 512, cursor paging). Measured on our account 2026-12-09:
 * 141 types on one page, answered 200 with the token the collector already uses. A catalogue an admin edits rarely,
 * so one read per org is held for six hours; a failed read is NOT held, so the next caller tries again.
 *
 * Read-only, the org's own token; the result holds only Samsara's labels for the org's own types.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../../env.js";
import { samsaraFetch } from "../lib/samsaraHttp.js";
import { loadSamsaraToken } from "../lib/samsaraToken.js";
import { NoSamsaraTokenError } from "../samsaraVehicleSync.js";

const HOLD_MS = 6 * 3_600_000;
/** A guard against a cursor that never ends; one page answered on our account. */
const MAX_PAGES = 20;

const held = new Map<string, { at: number; labels: Map<string, string> }>();

/** Tests only: drop what is held. */
export function forgetDvirDefectTypes(): void {
  held.clear();
}

export async function readDvirDefectTypeLabels(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  deps: { fetchImpl?: typeof fetch; now?: () => number } = {},
): Promise<Map<string, string>> {
  const now = (deps.now ?? Date.now)();
  const hit = held.get(orgId);
  if (hit && now - hit.at < HOLD_MS) return hit.labels;
  const token = await loadSamsaraToken(admin, env, orgId);
  if (!token) throw new NoSamsaraTokenError();
  const labels = new Map<string, string>();
  let after: string | undefined;
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw new Error(`Samsara /defect-types: more than ${MAX_PAGES} pages — refusing a partial read`);
    const url = new URL("/defect-types", env.SAMSARA_API_URL);
    url.searchParams.set("limit", "512");
    if (after) url.searchParams.set("after", after);
    const res = await samsaraFetch(env, token, url, { priority: "live", fetchImpl: deps.fetchImpl });
    if (!res.ok) throw new Error(`Samsara /defect-types answered ${res.status}`);
    const json = (await res.json()) as { data?: unknown[]; pagination?: { endCursor?: string; hasNextPage?: boolean } };
    for (const raw of json.data ?? []) {
      const d = raw as { id?: unknown; label?: unknown };
      if (typeof d.id === "string" && typeof d.label === "string" && d.label.trim()) labels.set(d.id, d.label.trim());
    }
    if (!json.pagination?.hasNextPage || !json.pagination.endCursor) break;
    after = json.pagination.endCursor;
  }
  held.set(orgId, { at: now, labels });
  return labels;
}
