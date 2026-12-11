import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readMatchedUnitIds } from "./units.js";

const ORG = "11111111-1111-4111-8111-111111111111";

describe("readMatchedUnitIds", () => {
  it("names the trucks and trailers FleetPal has matched, leaving out archived units, org-scoped", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        fleetpal_units: (q) =>
          q.filters().some((f) => f.col === "archived_at" && f.val === null)
            ? [{ vehicle_id: "v-1", trailer_id: null }, { vehicle_id: null, trailer_id: "t-1" }, { vehicle_id: null, trailer_id: null }]
            : [{ vehicle_id: "v-archived", trailer_id: null }],
      },
    });
    const m = await readMatchedUnitIds(rec.client, ORG);
    expect([...m.vehicleIds]).toEqual(["v-1"]);
    expect([...m.trailerIds]).toEqual(["t-1"]);
    expectOrgScoped(rec, ORG);
  });

  it("throws on a read error rather than answering 'nothing matched'", async () => {
    const rec = createSupabaseRecorder({ tables: { fleetpal_units: { data: null, error: { message: "down" } } } });
    await expect(readMatchedUnitIds(rec.client, ORG)).rejects.toThrow();
  });
});
