import type { SupabaseClient } from "@supabase/supabase-js";
import { V1_FUEL_TRANSACTION_COLUMNS, type V1FuelTransaction, type V1ListQuery } from "@silvicom/shared";
import { getOneById, pageByChange, type ChangeOrderedQuery, type OneRowQuery, type V1One, type V1Page } from "../../lib/v1Paging.js";

/**
 * `GET /v1/fuel-transactions` (INTEGRATION-API-PLAN API-4b). Fuel owns `fuel_transactions`.
 *
 * ⚠ Duplicates are LISTED, flagged `is_canonical: false`, where the fuel log filters them out. The log
 * shows today's truth; a partner syncing by `updated_since` holds yesterday's, and a fill that later
 * turns out to be a duplicate must reach it as a change, not vanish from the list. The dedupe is an
 * UPDATE, so `trg_ftxn_updated` moves the row into the partner's next sync.
 */
/** The rows `/v1` publishes from `fuel_transactions`: the one rule both the list and the by-id read go through. */
const rowsFuelTransactionsV1 = (admin: SupabaseClient, orgId: string) => admin.from("fuel_transactions").select(V1_FUEL_TRANSACTION_COLUMNS).eq("org_id", orgId);

export function listFuelTransactionsV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1FuelTransaction>> {
  return pageByChange<V1FuelTransaction>(rowsFuelTransactionsV1(admin, orgId) as unknown as ChangeOrderedQuery, page);
}

export function getFuelTransactionV1(admin: SupabaseClient, orgId: string, id: string): Promise<V1One<V1FuelTransaction>> {
  return getOneById<V1FuelTransaction>(rowsFuelTransactionsV1(admin, orgId) as unknown as OneRowQuery, id);
}
