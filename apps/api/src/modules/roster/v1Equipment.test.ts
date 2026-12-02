import { describe, it, expect } from "vitest";
import { V1_TRAILER_COLUMNS, V1_TRUCK_COLUMNS } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { listTrailersV1, listTrucksV1 } from "./v1Equipment.js";

describe("listTrucksV1 / listTrailersV1 (GET /v1/trucks, /v1/trailers)", () => {
  it.each([
    ["vehicles", listTrucksV1, V1_TRUCK_COLUMNS],
    ["trailers", listTrailersV1, V1_TRAILER_COLUMNS],
  ] as const)("%s: only the caller's org, every status, only the published columns", async (table, list, cols) => {
    const rec = createSupabaseRecorder({ tables: { [table]: { data: [] } } });
    expect(await list(rec.client, "org-1", { limit: 100 })).toEqual({ ok: true, data: [], next_cursor: null });
    expectOrgScoped(rec, "org-1");
    const q = rec.queries[0]!;
    expect(q.table).toBe(table);
    expect(q.filters().map((f) => f.col)).toEqual(["org_id"]);
    expect(q.ops.find((o) => o.method === "select")?.args[0]).toBe(cols);
  });
});
