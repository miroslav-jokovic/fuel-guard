import { describe, it, expect } from "vitest";
import { V1_FUEL_TRANSACTION_COLUMNS } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { getFuelTransactionV1, listFuelTransactionsV1 } from "./v1FuelTransactions.js";

describe("listFuelTransactionsV1 (GET /v1/fuel-transactions)", () => {
  it("reads only the caller's org and lists duplicates too (flagged, so a sync sees a fill become one)", async () => {
    const rec = createSupabaseRecorder({ tables: { fuel_transactions: { data: [] } } });
    expect(await listFuelTransactionsV1(rec.client, "org-1", { limit: 100 })).toEqual({ ok: true, data: [], next_cursor: null });
    expectOrgScoped(rec, "org-1");
    const q = rec.queries[0]!;
    expect(q.filters().map((f) => f.col)).toEqual(["org_id"]);
    expect(q.ops.find((o) => o.method === "select")?.args[0]).toBe(V1_FUEL_TRANSACTION_COLUMNS);
  });

  it("never publishes the card reference, and reads money as text so no float touches it", () => {
    const cols = V1_FUEL_TRANSACTION_COLUMNS.split(", ");
    expect(cols).not.toContain("card_ref");
    expect(cols).toEqual(expect.arrayContaining(["total_cost::text", "price_per_gal::text", "currency"]));
  });

  it("publishes money only beside its currency: a fill whose currency is not known gets null money (Q-API10)", async () => {
    const known = { id: "a", total_cost: "540.10", price_per_gal: "3.599", currency: "USD" };
    const unknown = { id: "b", total_cost: "400.00", price_per_gal: "4.000", currency: null };
    const rec = createSupabaseRecorder({ tables: { fuel_transactions: { data: [known, unknown] } } });
    const out = await listFuelTransactionsV1(rec.client, "org-1", { limit: 100 });
    expect(out.ok && out.data).toEqual([known, { id: "b", total_cost: null, price_per_gal: null, currency: null }]);
  });

  it("the by-id read applies the same money rule", async () => {
    const rec = createSupabaseRecorder({ tables: { fuel_transactions: { data: { id: "b", total_cost: "1.00", price_per_gal: "1.000", currency: null } } } });
    expect(await getFuelTransactionV1(rec.client, "org-1", "11111111-1111-4111-8111-111111111111")).toEqual({
      ok: true,
      row: { id: "b", total_cost: null, price_per_gal: null, currency: null },
    });
    expectOrgScoped(rec, "org-1");
  });
});
