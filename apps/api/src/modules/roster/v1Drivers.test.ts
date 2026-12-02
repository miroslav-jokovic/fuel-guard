import { describe, it, expect } from "vitest";
import { EMPLOYED_DRIVER_STATUSES, V1_DRIVER_COLUMNS } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { listDriversV1 } from "./v1Drivers.js";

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
