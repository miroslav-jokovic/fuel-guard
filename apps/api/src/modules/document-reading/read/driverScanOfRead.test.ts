import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { driverScanOfRead } from "./driverScanOfRead.js";

/**
 * W6b: which driver-scan photos a read was made of — the W1 join walked backwards. What it can get wrong: naming
 * another carrier's rows (service role), or calling a read that mixes an office upload into a stop's pages a stop's.
 */
const ORG = "org-1";
function world(origins: Array<{ origin: string; origin_ref: string | null }>, assemblyId: string | null = "asm-1") {
  return createSupabaseRecorder({
    tables: {
      document_reads: [{ id: "read-1", assembly_id: assemblyId }],
      document_assembly_pages: origins.map((_, i) => ({ assembly_id: "asm-1", page_id: `page-${i}`, position: i + 1 })),
      document_pages: origins.map((_, i) => ({ id: `page-${i}`, source_id: `src-${i}` })),
      document_sources: origins.map((o, i) => ({ id: `src-${i}`, ...o })),
    },
  });
}

describe("driverScanOfRead", () => {
  it("names the photos and the image count of a read made of driver scans", async () => {
    const rec = world([{ origin: "driver_scan", origin_ref: "photo-1" }, { origin: "driver_scan", origin_ref: "photo-2" }]);
    expect(await driverScanOfRead(rec.client, ORG, "read-1")).toEqual({ photoIds: ["photo-1", "photo-2"], imageCount: 2 });
    expectOrgScoped(rec, ORG);
  });

  it("is null for a read with no assembly, and for an assembly with any page that is not a driver scan", async () => {
    expect(await driverScanOfRead(world([{ origin: "driver_scan", origin_ref: "p" }], null).client, ORG, "read-1")).toBeNull();
    expect(await driverScanOfRead(world([{ origin: "driver_scan", origin_ref: "p" }, { origin: "upload", origin_ref: null }]).client, ORG, "read-1")).toBeNull();
  });
});
