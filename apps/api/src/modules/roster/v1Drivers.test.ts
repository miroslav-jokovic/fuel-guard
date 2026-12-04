import { describe, it, expect } from "vitest";
import { EMPLOYED_DRIVER_STATUSES, V1_DRIVER_COLUMNS } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { getDriverV1, listDriversV1 } from "./v1Drivers.js";

describe("listDriversV1 (GET /v1/drivers)", () => {
  it("reads only the caller's org, only employed drivers, archived included, and only the published columns", async () => {
    const rec = createSupabaseRecorder({ tables: { drivers: { data: [] } } });
    const out = await listDriversV1(rec.client, "org-1", { limit: 100 });
    expect(out).toEqual({ ok: true, data: [], next_cursor: null });
    expectOrgScoped(rec, "org-1");
    const q = rec.queries[0]!;
    expect(q.filters()).toContainEqual({ col: "status", val: [...EMPLOYED_DRIVER_STATUSES] });
    expect(q.filters().some((f) => f.col === "archived_at")).toBe(false);
    expect(q.ops.find((o) => o.method === "select")?.args[0]).toBe(V1_DRIVER_COLUMNS);
  });
});

describe("getDriverV1 (GET /v1/drivers/{id})", () => {
  it("reads one row through the list's own rule: the caller's org, employed drivers only, the published columns", async () => {
    const id = "44444444-4444-4444-8444-444444444444";
    const rec = createSupabaseRecorder({ tables: { drivers: { data: null } } });
    expect(await getDriverV1(rec.client, "org-1", id)).toEqual({ ok: true, row: null });
    expectOrgScoped(rec, "org-1");
    const q = rec.queries[0]!;
    expect(q.filters()).toContainEqual({ col: "status", val: [...EMPLOYED_DRIVER_STATUSES] });
    expect(q.filters()).toContainEqual({ col: "id", val: id });
    expect(q.ops.find((o) => o.method === "select")?.args[0]).toBe(V1_DRIVER_COLUMNS);
  });
});
