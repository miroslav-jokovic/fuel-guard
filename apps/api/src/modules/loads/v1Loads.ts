import type { SupabaseClient } from "@supabase/supabase-js";
import { V1_LOAD_COLUMNS, V1_LOAD_STOP_COLUMNS, type V1ListQuery, type V1Load, type V1LoadStop } from "@silvicom/shared";
import { pageByChange, type ChangeOrderedQuery, type V1Page } from "../../lib/v1Paging.js";

/**
 * `GET /v1/loads` and `GET /v1/load-stops` (INTEGRATION-API-PLAN API-4b). Loads owns both tables.
 *
 * Every load and every stop, all statuses: a delivered or canceled load keeps its row, and a stop McLeod
 * stopped listing keeps its row with `mcleod_removed_at` set, so a partner syncing by `updated_since`
 * sees both leave. Two lists rather than stops nested in loads because a stop's change does not move
 * its load's `updated_at` (`publicApi/loads.ts` explains). The org filter is the tenancy.
 *
 * Rates are not selected at all (D-RATE7): `/v1` does not publish charges, so there is nothing to withhold.
 */
export function listLoadsV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1Load>> {
  const query = admin.from("loads").select(V1_LOAD_COLUMNS).eq("org_id", orgId);
  return pageByChange<V1Load>(query as unknown as ChangeOrderedQuery, page);
}

export function listLoadStopsV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1LoadStop>> {
  const query = admin.from("load_stops").select(V1_LOAD_STOP_COLUMNS).eq("org_id", orgId);
  return pageByChange<V1LoadStop>(query as unknown as ChangeOrderedQuery, page);
}
