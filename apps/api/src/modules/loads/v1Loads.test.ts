import { describe, it, expect } from "vitest";
import { V1_LOAD_COLUMNS, V1_LOAD_DISPATCH_COLUMNS, V1_LOAD_STOP_COLUMNS } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { getLoadDispatchV1, listLoadDispatchesV1, listLoadStopsV1, listLoadsV1 } from "./v1Loads.js";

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

  it("load_dispatches: only the caller's org, by sent_at, never the driver's phone or the SMS provider's id", async () => {
    const rec = createSupabaseRecorder({ tables: { load_dispatches: { data: [] } } });
    expect(await listLoadDispatchesV1(rec.client, "org-1", { limit: 100, updated_since: "2026-12-01T00:00:00Z" }, "sent_at")).toEqual({
      ok: true,
      data: [],
      next_cursor: null,
    });
    expectOrgScoped(rec, "org-1");
    const q = rec.queries[0]!;
    expect(q.table).toBe("load_dispatches");
    expect(q.ops.find((o) => o.method === "select")?.args[0]).toBe(V1_LOAD_DISPATCH_COLUMNS);
    expect(q.ops.find((o) => o.method === "order")?.args[0]).toBe("sent_at");
    expect(V1_LOAD_DISPATCH_COLUMNS).not.toMatch(/recipient|provider_message_id|sent_by/);
  });

  it("load_dispatches by id goes through the same org-filtered rule", async () => {
    const rec = createSupabaseRecorder({ tables: { load_dispatches: { data: null } } });
    expect(await getLoadDispatchV1(rec.client, "org-1", "11111111-1111-4111-8111-111111111111")).toEqual({ ok: true, row: null });
    expectOrgScoped(rec, "org-1");
  });
});
