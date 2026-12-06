import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readVehiclePosition } from "./vehiclePositionReads.js";

const ORG = "00000000-0000-4000-8000-0000000000aa";
const TRUCK = "00000000-0000-4000-8000-00000000c765";

// D-ORC118: the orchestrator's re-read before an action is the live map's own row, one truck, org-scoped.
describe("readVehiclePosition (D-ORC118)", () => {
  it("reads one truck's row from vehicle_positions, scoped to the org, as numbers and its sample time", async () => {
    const rec = createSupabaseRecorder({ tables: { vehicle_positions: [{ lat: "39.1", lng: "-94.6", sampled_at: "2026-12-05T20:33:20Z" }] } });
    expect(await readVehiclePosition(rec.client as unknown as SupabaseClient, ORG, TRUCK)).toEqual({ lat: 39.1, lng: -94.6, sampledAt: "2026-12-05T20:33:20Z" });
    expect(rec.queries.map((q) => q.table)).toEqual(["vehicle_positions"]);
    expect(rec.queries[0]!.filters()).toEqual(expect.arrayContaining([expect.objectContaining({ col: "vehicle_id", val: TRUCK })]));
    expectOrgScoped(rec, ORG);
  });

  it("no row is null, and a failed read throws rather than reading as no position", async () => {
    expect(await readVehiclePosition(createSupabaseRecorder({ tables: { vehicle_positions: [] } }).client as unknown as SupabaseClient, ORG, TRUCK)).toBeNull();
    const bad = createSupabaseRecorder({ tables: { vehicle_positions: { data: null, error: { message: "boom" } } } });
    await expect(readVehiclePosition(bad.client as unknown as SupabaseClient, ORG, TRUCK)).rejects.toThrow("boom");
  });
});
