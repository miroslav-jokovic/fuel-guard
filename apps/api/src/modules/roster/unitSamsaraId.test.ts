import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readUnitSamsaraId } from "./samsaraSubjectReads.js";

// The follow-up desk keys a unit by its Samsara id (0653 `subject_samsara_id`); the road worker's breakdown case knows
// the roster id. This is the one read between them, org-scoped like every service-role read.
const ORG = "00000000-0000-4000-8000-0000000000a1";

describe("readUnitSamsaraId — a roster unit's desk key", () => {
  it("reads a truck's Samsara vehicle id and number, org-scoped", async () => {
    const rec = createSupabaseRecorder({ tables: { vehicles: [{ samsara_vehicle_id: " 281474976710655 ", unit_number: "101" }] } });
    expect(await readUnitSamsaraId(rec.client as never, ORG, { kind: "truck", id: "v1" })).toEqual({ samsaraId: "281474976710655", unitNumber: "101" });
    expect(rec.queries.map((q) => q.table)).toEqual(["vehicles"]);
    expectOrgScoped(rec, ORG);
  });

  it("reads a trailer's Samsara asset id; a blank id is no id; no row is null", async () => {
    const rec = createSupabaseRecorder({ tables: { trailers: [{ samsara_asset_id: "  ", unit_number: "T9" }] } });
    expect(await readUnitSamsaraId(rec.client as never, ORG, { kind: "trailer", id: "t9" })).toEqual({ samsaraId: null, unitNumber: "T9" });
    expect(rec.queries.map((q) => q.table)).toEqual(["trailers"]);
    expectOrgScoped(rec, ORG);
    const none = createSupabaseRecorder({ tables: { trailers: [] } });
    expect(await readUnitSamsaraId(none.client as never, ORG, { kind: "trailer", id: "t9" })).toBeNull();
  });

  it("a failed read throws — never an answer of 'no Samsara id'", async () => {
    const rec = createSupabaseRecorder({ tables: { vehicles: { error: { message: "boom" } } as never } });
    await expect(readUnitSamsaraId(rec.client as never, ORG, { kind: "truck", id: "v1" })).rejects.toThrow("vehicles: boom");
  });
});
