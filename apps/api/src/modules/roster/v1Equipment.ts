import type { SupabaseClient } from "@supabase/supabase-js";
import { V1_TRAILER_COLUMNS, V1_TRUCK_COLUMNS, type V1ListQuery, type V1Trailer, type V1Truck } from "@silvicom/shared";
import { getOneById, pageByChange, type ChangeOrderedQuery, type OneRowQuery, type V1One, type V1Page } from "../../lib/v1Paging.js";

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
/** The rows `/v1` publishes from `vehicles`: the one rule both the list and the by-id read go through. */
const rowsTrucksV1 = (admin: SupabaseClient, orgId: string) => admin.from("vehicles").select(V1_TRUCK_COLUMNS).eq("org_id", orgId);

export function listTrucksV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1Truck>> {
  return pageByChange<V1Truck>(rowsTrucksV1(admin, orgId) as unknown as ChangeOrderedQuery, page);
}

export function getTruckV1(admin: SupabaseClient, orgId: string, id: string): Promise<V1One<V1Truck>> {
  return getOneById<V1Truck>(rowsTrucksV1(admin, orgId) as unknown as OneRowQuery, id);
}

/** The rows `/v1` publishes from `trailers`: the one rule both the list and the by-id read go through. */
const rowsTrailersV1 = (admin: SupabaseClient, orgId: string) => admin.from("trailers").select(V1_TRAILER_COLUMNS).eq("org_id", orgId);

export function listTrailersV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1Trailer>> {
  return pageByChange<V1Trailer>(rowsTrailersV1(admin, orgId) as unknown as ChangeOrderedQuery, page);
}

export function getTrailerV1(admin: SupabaseClient, orgId: string, id: string): Promise<V1One<V1Trailer>> {
  return getOneById<V1Trailer>(rowsTrailersV1(admin, orgId) as unknown as OneRowQuery, id);
}
