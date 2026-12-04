import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { latestReadOfDriverScan } from "./latestReadOfDriverScan.js";

describe("latestReadOfDriverScan (W7c)", () => {
  it("walks photos → driver-scan sources → pages → assemblies → the newest shipping-document read, org-scoped", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        document_sources: [{ id: "s1" }],
        document_pages: [{ id: "pg1" }],
        document_assembly_pages: [{ assembly_id: "a1" }, { assembly_id: "a1" }],
        document_reads: [{ id: "read-2" }],
      },
    });
    expect(await latestReadOfDriverScan(rec.client, "org-1", ["p1"])).toBe("read-2");
    const sources = rec.queries.find((q) => q.table === "document_sources")!;
    expect(sources.ops.some((o) => o.method === "eq" && o.args[0] === "origin" && o.args[1] === "driver_scan")).toBe(true);
    const reads = rec.queries.find((q) => q.table === "document_reads")!;
    expect(reads.ops.find((o) => o.method === "order")?.args).toEqual(["created_at", { ascending: false }]);
    expectOrgScoped(rec, "org-1");
  });

  it("is null before the pages are filed", async () => {
    const rec = createSupabaseRecorder({ tables: { document_sources: [] } });
    expect(await latestReadOfDriverScan(rec.client, "org-1", ["p1"])).toBeNull();
    expect(await latestReadOfDriverScan(rec.client, "org-1", [])).toBeNull();
  });
});
