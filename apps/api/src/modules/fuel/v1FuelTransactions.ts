import type { SupabaseClient } from "@supabase/supabase-js";
import { V1_FUEL_TRANSACTION_COLUMNS, v1FuelMoney, type V1FuelTransaction, type V1ListQuery } from "@silvicom/shared";
import { getOneById, pageByChange, type ChangeOrderedQuery, type OneRowQuery, type V1One, type V1Page } from "../../lib/v1Paging.js";

/**
 * `GET /v1/fuel-transactions` (INTEGRATION-API-PLAN API-4b). Fuel owns `fuel_transactions`.
 *
 * ⚠ Duplicates are LISTED, flagged `is_canonical: false`, where the fuel log filters them out. The log
 * shows today's truth; a partner syncing by `updated_since` holds yesterday's, and a fill that later
 * turns out to be a duplicate must reach it as a change, not vanish from the list. The dedupe is an
 * UPDATE, so `trg_ftxn_updated` moves the row into the partner's next sync.
 *
 * Money leaves only beside its currency (`v1FuelMoney`, Q-API10): both reads pass every row through it.
 */
/** The rows `/v1` publishes from `fuel_transactions`: the one rule both the list and the by-id read go through. */
const rowsFuelTransactionsV1 = (admin: SupabaseClient, orgId: string) => admin.from("fuel_transactions").select(V1_FUEL_TRANSACTION_COLUMNS).eq("org_id", orgId);

export async function listFuelTransactionsV1(admin: SupabaseClient, orgId: string, page: V1ListQuery): Promise<V1Page<V1FuelTransaction>> {
  const out = await pageByChange<V1FuelTransaction>(rowsFuelTransactionsV1(admin, orgId) as unknown as ChangeOrderedQuery, page);
  return out.ok ? { ...out, data: out.data.map(v1FuelMoney) } : out;
}

export async function getFuelTransactionV1(admin: SupabaseClient, orgId: string, id: string): Promise<V1One<V1FuelTransaction>> {
  const out = await getOneById<V1FuelTransaction>(rowsFuelTransactionsV1(admin, orgId) as unknown as OneRowQuery, id);
  return out.ok && out.row ? { ok: true, row: v1FuelMoney(out.row) } : out;
}
