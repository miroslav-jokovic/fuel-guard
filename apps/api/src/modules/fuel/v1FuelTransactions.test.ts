import { describe, it, expect } from "vitest";
import { V1_FUEL_TRANSACTION_COLUMNS } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { listFuelTransactionsV1 } from "./v1FuelTransactions.js";

describe("listFuelTransactionsV1 (GET /v1/fuel-transactions)", () => {
  it("reads only the caller's org and lists duplicates too (flagged, so a sync sees a fill become one)", async () => {
    const rec = createSupabaseRecorder({ tables: { fuel_transactions: { data: [] } } });
    expect(await listFuelTransactionsV1(rec.client, "org-1", { limit: 100 })).toEqual({ ok: true, data: [], next_cursor: null });
    expectOrgScoped(rec, "org-1");
    const q = rec.queries[0]!;
    expect(q.filters().map((f) => f.col)).toEqual(["org_id"]);
    expect(q.ops.find((o) => o.method === "select")?.args[0]).toBe(V1_FUEL_TRANSACTION_COLUMNS);
  });

  it("publishes neither the card reference nor money without a currency (Q-API10)", () => {
    for (const col of ["card_ref", "total_cost", "price_per_gal"]) expect(V1_FUEL_TRANSACTION_COLUMNS.split(", ")).not.toContain(col);
  });
});
