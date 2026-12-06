import type { SupabaseClient } from "@supabase/supabase-js";
import {
  V1_LOAD_COLUMNS,
  V1_LOAD_DISPATCH_COLUMNS,
  V1_LOAD_STOP_COLUMNS,
  type V1ChangeColumn,
  type V1ListQuery,
  type V1Load,
  type V1LoadDispatch,
  type V1LoadStop,
} from "@silvicom/shared";
import { getOneById, pageByChange, type ChangeOrderedQuery, type OneRowQuery, type V1One, type V1Page } from "../../lib/v1Paging.js";

/**
 * `GET /v1/loads`, `GET /v1/load-stops` (INTEGRATION-API-PLAN API-4b) and `GET /v1/load-dispatches` (API-5w).
 * Loads owns all three tables.
 *
 * Every load and every stop, all statuses: a delivered or canceled load keeps its row, and a stop McLeod
 * stopped listing keeps its row with `mcleod_removed_at` set, so a partner syncing by `updated_since`
 * sees both leave. Two lists rather than stops nested in loads because a stop's change does not move
 * its load's `updated_at` (`publicApi/loads.ts` explains). The org filter is the tenancy.
 *
 * Rates are not selected at all (D-RATE7): `/v1` does not publish charges, so there is nothing to withhold.
 */
/** The rows `/v1` publishes from `loads`: the one rule both the list and the by-id read go through. */
const rowsLoadsV1 = (admin: SupabaseClient, orgId: string) => admin.from("loads").select(V1_LOAD_COLUMNS).eq("org_id", orgId);

export function listLoadsV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1Load>> {
  return pageByChange<V1Load>(rowsLoadsV1(admin, orgId) as unknown as ChangeOrderedQuery, page);
}

export function getLoadV1(admin: SupabaseClient, orgId: string, id: string): Promise<V1One<V1Load>> {
  return getOneById<V1Load>(rowsLoadsV1(admin, orgId) as unknown as OneRowQuery, id);
}

/** The rows `/v1` publishes from `load_stops`: the one rule both the list and the by-id read go through. */
const rowsLoadStopsV1 = (admin: SupabaseClient, orgId: string) => admin.from("load_stops").select(V1_LOAD_STOP_COLUMNS).eq("org_id", orgId);

export function listLoadStopsV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1LoadStop>> {
  return pageByChange<V1LoadStop>(rowsLoadStopsV1(admin, orgId) as unknown as ChangeOrderedQuery, page);
}

export function getLoadStopV1(admin: SupabaseClient, orgId: string, id: string): Promise<V1One<V1LoadStop>> {
  return getOneById<V1LoadStop>(rowsLoadStopsV1(admin, orgId) as unknown as OneRowQuery, id);
}

/**
 * The rows `/v1` publishes from `load_dispatches` (API-5w): every Send, whichever door it came through.
 * Ordered by `sent_at`, not `updated_at` — the table is append-only and has none; the catalogue's `changedAt`
 * says so and the router passes it in (`publicApi/loadDispatch.ts`).
 */
const rowsLoadDispatchesV1 = (admin: SupabaseClient, orgId: string) =>
  admin.from("load_dispatches").select(V1_LOAD_DISPATCH_COLUMNS).eq("org_id", orgId);

export function listLoadDispatchesV1(
  admin: SupabaseClient,
  orgId: string,
  page: V1ListQuery,
  column: V1ChangeColumn,
): Promise<V1Page<V1LoadDispatch>> {
  return pageByChange<V1LoadDispatch>(rowsLoadDispatchesV1(admin, orgId) as unknown as ChangeOrderedQuery, page, column);
}

export function getLoadDispatchV1(admin: SupabaseClient, orgId: string, id: string): Promise<V1One<V1LoadDispatch>> {
  return getOneById<V1LoadDispatch>(rowsLoadDispatchesV1(admin, orgId) as unknown as OneRowQuery, id);
}
