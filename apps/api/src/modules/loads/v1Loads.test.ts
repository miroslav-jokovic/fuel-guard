import { describe, it, expect } from "vitest";
import { V1_LOAD_COLUMNS, V1_LOAD_STOP_COLUMNS } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { listLoadStopsV1, listLoadsV1 } from "./v1Loads.js";

describe("listLoadsV1 / listLoadStopsV1 (GET /v1/loads, /v1/load-stops)", () => {
  it.each([
    ["loads", listLoadsV1, V1_LOAD_COLUMNS],
    ["load_stops", listLoadStopsV1, V1_LOAD_STOP_COLUMNS],
  ] as const)("%s: only the caller's org, every status, only the published columns", async (table, list, cols) => {
    const rec = createSupabaseRecorder({ tables: { [table]: { data: [] } } });
    expect(await list(rec.client, "org-1", { limit: 100 })).toEqual({ ok: true, data: [], next_cursor: null });
    expectOrgScoped(rec, "org-1");
    const q = rec.queries[0]!;
    expect(q.table).toBe(table);
    expect(q.filters().map((f) => f.col)).toEqual(["org_id"]);
    expect(q.ops.find((o) => o.method === "select")?.args[0]).toBe(cols);
  });

  it("never selects a rate or charge (D-RATE7: /v1 publishes none)", () => {
    expect(V1_LOAD_COLUMNS).not.toMatch(/rate|charge/);
  });
});
