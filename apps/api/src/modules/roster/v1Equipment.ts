import type { SupabaseClient } from "@supabase/supabase-js";
import { V1_TRAILER_COLUMNS, V1_TRUCK_COLUMNS, type V1ListQuery, type V1Trailer, type V1Truck } from "@silvicom/shared";
import { pageByChange, type ChangeOrderedQuery, type V1Page } from "../../lib/v1Paging.js";

/**
 * `GET /v1/trucks` and `GET /v1/trailers` — the fleet, paged by change (INTEGRATION-API-PLAN API-4b).
 *
 * Roster owns `vehicles` and `trailers` (scripts/table-modules.json), so their `/v1` reads live here
 * beside the drivers'. Every unit is listed, retired and sold ones included: they keep their row with a
 * `status`, and a partner syncing by `updated_since` must see a truck leave service, which a filter
 * would hide. The org filter is the tenancy (the service role bypasses RLS).
 *
 * ⚠ `trailers.updated_at` only moves on edit since 0693 (API-4t). Edits made before it never moved the
 * column, so a first full read is what a partner starts from; `updated_since` is right from then on.
 */
export function listTrucksV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1Truck>> {
  const query = admin.from("vehicles").select(V1_TRUCK_COLUMNS).eq("org_id", orgId);
  return pageByChange<V1Truck>(query as unknown as ChangeOrderedQuery, page);
}

export function listTrailersV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1Trailer>> {
  const query = admin.from("trailers").select(V1_TRAILER_COLUMNS).eq("org_id", orgId);
  return pageByChange<V1Trailer>(query as unknown as ChangeOrderedQuery, page);
}
