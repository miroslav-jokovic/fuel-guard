import { describe, expect, it } from "vitest";
import { isUnknown } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../../../testing/supabaseRecorder.js";
import { readSourceOwn } from "./sourceOwn.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const L = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const NOW = new Date("2026-12-11T15:00:00.000Z");

// Planted rows: no real load, customer or broker (the repository is public).
const loadRow = {
  id: L, ref: "900001", status: "pending_approval", source: "tms", external_status: "A", driver_id: null, vehicle_id: null,
  customer_code: "CUST1", customer_name: "Planted Customer", broker_ref: "BR-1", commodity: "PAPER", weight_lbs: "42000",
  pieces: 22, hazmat: false, equipment: "reefer", created_at: "2026-12-09T15:00:00Z",
};
const stopRow = {
  load_id: L, seq: 1, kind: "pickup", name: "Stop 1", location_name: null, city: "Howell", state: "MI", postal_code: "48843",
  appointment_start: "2026-12-11T14:00:00Z", appointment_end: null, lat: "42.6", lon: "-83.9",
};

describe("readSourceOwn (RES-8 source_own, read half)", () => {
  it("answers our open loads as postings read now, org-scoped, with no price read and no assigned trailer passed as needed", async () => {
    const rec = createSupabaseRecorder({ tables: { loads: [loadRow], load_stops: [stopRow] } });
    const a = await readSourceOwn(rec.client, ORG, NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.truncated).toBe(false);
    expect(a.postings).toHaveLength(1);
    expect(a.postings[0]).toMatchObject({ source: "own", sourcePostingId: L, readAt: NOW.toISOString(), equipmentRequired: null });
    expect(a.postings[0]!.stops[0]).toMatchObject({ lat: 42.6, lng: -83.9 });
    expect(rec.forTable("load_charges")).toHaveLength(0);
    expectOrgScoped(rec, ORG);
  });

  it("answers unknown, naming the failure, when the list cannot be read", async () => {
    const rec = createSupabaseRecorder({ tables: { loads: { data: null, error: { message: "statement timeout" } } } });
    const a = await readSourceOwn(rec.client, ORG, NOW);
    expect(isUnknown(a) && a.unknownWhy).toBe("our own open loads could not be read: statement timeout");
  });
});
