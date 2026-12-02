import type { SupabaseClient } from "@supabase/supabase-js";
import { EMPLOYED_DRIVER_STATUSES, V1_DRIVER_COLUMNS, type V1Driver, type V1ListQuery } from "@silvicom/shared";
import { pageByChange, type ChangeOrderedQuery, type V1Page } from "../../lib/v1Paging.js";

/**
 * `GET /v1/drivers` — the roster, paged by change (INTEGRATION-API-PLAN API-4a).
 *
 * Roster owns `drivers` (docs/ARCHITECTURE.md §3), so its `/v1` read lives here, beside the page's
 * own list (`routes/drivers.ts`), and applies the same two rules that list does:
 *  - the caller's org, always (the service role bypasses RLS — this filter IS the tenancy);
 *  - employed statuses only: an applicant is Recruitment's, not the roster's.
 * It differs in one way, on purpose: archived drivers are INCLUDED (with `archived_at` set) rather
 * than behind `?archived=true`, because a partner syncing by `updated_since` must see a driver leave
 * the roster, and a row that silently stops appearing is indistinguishable from one never changed.
 */
export function listDriversV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1Driver>> {
  const query = admin
    .from("drivers")
    .select(V1_DRIVER_COLUMNS)
    .eq("org_id", orgId)
    .in("status", [...EMPLOYED_DRIVER_STATUSES]);
  return pageByChange<V1Driver>(query as unknown as ChangeOrderedQuery, page);
}
