import { describe, expect, it } from "vitest";
import { EMPTY_SENSOR_STATE, foldTireSensor, type TireSensorState } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { loadTireStates, saveTireStates, tireEpisodeKey, tireStateKey } from "./tireStateStore.js";

// ORC-T1 v2 T1-5: the tire data contract's state between polls (migration 0729).
const ORG = "org-1";
const TRUCK = "veh-1";
const POS = "axle1tirefromleft1";
const NOW = "2026-12-06T20:00:00.000Z";
const folded: TireSensorState = foldTireSensor(EMPTY_SENSOR_STATE, { kpa: 760, tempC: 12, at: NOW }, { priorSlope: 3, baroKpa: 99 });

describe("loadTireStates", () => {
  it("reads all three tables org-scoped, only open episodes, keyed for the fold", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        tire_sensor_states: [{ vehicle_id: TRUCK, position: POS, state: folded }],
        tire_truck_states: [
          { vehicle_id: TRUCK, encoding: "absolute", encoding_source: "same_model", encoding_proven_at: NOW, baro_kpa: "99.10", baro_at: NOW, swaps: {}, usual_excess: { [POS]: 2 } },
        ],
        tire_signal_episodes: [
          { id: "ep-1", vehicle_id: TRUCK, positions: ["axle3tirefromleft3", "axle3tirefromleft1"], kind: "flat", started_at: NOW, last_at: NOW, ended_at: null, peak: "104", detail: {} },
        ],
      },
    });
    const s = await loadTireStates(rec.client, ORG);
    expectOrgScoped(rec, ORG);
    expect(rec.queries.find((q) => q.table === "tire_signal_episodes")!.ops.some((o) => o.method === "is" && o.args[0] === "ended_at")).toBe(true);
    expect(s.sensors.get(tireStateKey(TRUCK, POS))).toEqual(folded);
    expect(s.invalid).toBe(0);
    expect(s.trucks.get(TRUCK)).toMatchObject({ encoding: "absolute", encodingSource: "same_model", baroKpa: 99.1 });
    // a pair is keyed sorted, whichever order it was stored in
    expect(s.open.get(tireEpisodeKey(TRUCK, "flat", ["axle3tirefromleft1", "axle3tirefromleft3"]))).toMatchObject({ id: "ep-1", peak: 104 });
  });

  it("a stored state that fails the contract's schema restarts empty and is counted, never half-read", async () => {
    const rec = createSupabaseRecorder({
      tables: { tire_sensor_states: [{ vehicle_id: TRUCK, position: POS, state: { ...folded, ring: "corrupt" } }], tire_truck_states: [], tire_signal_episodes: [] },
    });
    const s = await loadTireStates(rec.client, ORG);
    expect(s.invalid).toBe(1);
    expect(s.sensors.get(tireStateKey(TRUCK, POS))).toEqual(EMPTY_SENSOR_STATE);
  });
});

describe("saveTireStates", () => {
  it("writes whole rows org-scoped: episode updates by id first, then inserts, then both state tables", async () => {
    const rec = createSupabaseRecorder({ tables: {} });
    await saveTireStates(
      rec.client,
      ORG,
      {
        sensors: [{ vehicleId: TRUCK, position: POS, state: folded }],
        trucks: [{ vehicleId: TRUCK, encoding: "unknown", encodingSource: "none", encodingProvenAt: null, baroKpa: 99.123, baroAt: NOW, swaps: {}, usualExcess: {} }],
        opened: [{ vehicleId: TRUCK, positions: [POS], kind: "flat", startedAt: NOW, lastAt: NOW, endedAt: null, peak: 104, detail: { encoding: "unknown" } }],
        changed: [{ id: "ep-0", vehicleId: TRUCK, positions: [POS], kind: "air_loss", startedAt: NOW, lastAt: NOW, endedAt: NOW, peak: 0.12, detail: {} }],
      },
      NOW,
    );
    expectOrgScoped(rec, ORG);
    const writes = rec.queries.filter((q) => q.write);
    expect(writes.map((q) => `${q.table}:${q.write!.method}`)).toEqual([
      "tire_signal_episodes:update",
      "tire_signal_episodes:insert",
      "tire_sensor_states:upsert",
      "tire_truck_states:upsert",
    ]);
    expect(writes[0]!.filters()).toEqual(expect.arrayContaining([{ col: "id", val: "ep-0" }]));
    const sensorRow = (writes[2]!.write!.payload as Array<Record<string, unknown>>)[0]!;
    expect(sensorRow).toMatchObject({ org_id: ORG, vehicle_id: TRUCK, position: POS, first_seen_at: NOW, last_at: NOW, updated_at: NOW });
    const truckRow = (writes[3]!.write!.payload as Array<Record<string, unknown>>)[0]!;
    expect(truckRow).toMatchObject({ org_id: ORG, encoding: "unknown", encoding_source: "none", baro_kpa: 99.12 });
  });
});
