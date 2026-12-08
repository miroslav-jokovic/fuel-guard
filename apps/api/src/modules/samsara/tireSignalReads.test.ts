import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readTireSignals } from "./tireSignalReads.js";

const ORG = "00000000-0000-4000-8000-0000000000a1";
const TRUCK = "00000000-0000-4000-8000-00000000c765";
const NOW = "2026-12-07T10:00:00.000Z";

describe("readTireSignals (the tire playbook's read, T1-8)", () => {
  it("reads the asked kinds open or ended since, two numbers of each sensor's state, and each truck's encoding — all org-scoped", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        tire_signal_episodes: [
          { id: "ep-1", vehicle_id: TRUCK, positions: ["axle1tirefromleft2", "axle1tirefromleft1"], kind: "air_loss", started_at: NOW, last_at: NOW, ended_at: null, peak: "0.2500", detail: { lossNow: 0.22 } },
        ],
        tire_sensor_states: [
          { vehicle_id: TRUCK, position: "axle1tirefromleft1", last_at: NOW, last_kpa: 560 },
          { vehicle_id: TRUCK, position: "axle1tirefromleft2", last_at: null, last_kpa: null },
        ],
        tire_truck_states: [{ vehicle_id: TRUCK, encoding: "absolute", encoding_source: "same_model" }],
      },
    });
    const r = await readTireSignals(rec.client, ORG, ["flat", "air_loss"], "2026-12-06T10:00:00.000Z");
    expectOrgScoped(rec, ORG);
    const sensors = rec.queries.find((q) => q.table === "tire_sensor_states")!;
    // never the whole fold state: it is kilobytes per tire, and the world is read every tick
    expect(JSON.stringify(sensors.ops)).toContain("state->lastKpa");
    expect(JSON.stringify(sensors.ops)).not.toMatch(/"vehicle_id, position, state"/);
    const eps = rec.queries.find((q) => q.table === "tire_signal_episodes")!;
    expect(eps.ops.some((o) => o.method === "in" && o.args[0] === "kind")).toBe(true);
    expect(eps.ops.some((o) => o.method === "or" && String(o.args[0]).includes("ended_at.gte.2026-12-06T10:00:00.000Z"))).toBe(true);
    expect(r.episodes[0]).toMatchObject({ id: "ep-1", positions: ["axle1tirefromleft1", "axle1tirefromleft2"], peak: 0.25, detail: { lossNow: 0.22 } });
    expect(r.positions).toEqual([
      { vehicleId: TRUCK, position: "axle1tirefromleft1", lastKpa: 560, lastAt: NOW },
      { vehicleId: TRUCK, position: "axle1tirefromleft2", lastKpa: null, lastAt: null },
    ]);
    expect(r.encodings.get(TRUCK)).toEqual({ encoding: "absolute", encodingSource: "same_model" });
  });

  it("reads every tire past PostgREST's 1,000-row cap, so the playbook's world is never missing trucks", async () => {
    const tires = Array.from({ length: 1_001 }, (_, i) => ({ vehicle_id: `veh-${String(i).padStart(4, "0")}`, position: "axle1tirefromleft1", last_at: NOW, last_kpa: 700 }));
    const rec = createSupabaseRecorder({
      tables: { tire_signal_episodes: [], tire_sensor_states: { data: [], error: null, pages: [tires.slice(0, 1_000), tires.slice(1_000)] }, tire_truck_states: [] },
    });
    const r = await readTireSignals(rec.client, ORG, ["flat"], NOW);
    expectOrgScoped(rec, ORG);
    expect(r.positions).toHaveLength(1_001);
    expect(rec.forTable("tire_sensor_states")).toHaveLength(2);
    expect(rec.queries.every((q) => q.ops.some((o) => o.method === "order"))).toBe(true);
  });
});
