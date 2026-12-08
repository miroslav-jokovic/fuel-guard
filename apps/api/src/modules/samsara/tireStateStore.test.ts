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

  it("reads every sensor past PostgREST's 1,000-row cap, page by page, so no tire folds from empty and is saved over its history", async () => {
    // A server cap of 1,000 answers a single read with the first 1,000 rows and no error; 1,001 tires is two pages.
    const sensors = Array.from({ length: 1_001 }, (_, i) => ({ vehicle_id: `veh-${String(i).padStart(4, "0")}`, position: POS, state: folded }));
    const rec = createSupabaseRecorder({
      tables: { tire_sensor_states: { data: [], error: null, pages: [sensors.slice(0, 1_000), sensors.slice(1_000)] }, tire_truck_states: [], tire_signal_episodes: [] },
    });
    const s = await loadTireStates(rec.client, ORG);
    expectOrgScoped(rec, ORG);
    expect(s.sensors.size).toBe(1_001);
    expect(s.sensors.get(tireStateKey("veh-1000", POS))).toEqual(folded);
    const reads = rec.forTable("tire_sensor_states");
    expect(reads).toHaveLength(2);
    // a stable order, or a page boundary could skip one tire and repeat another
    expect(reads.every((q) => q.ops.some((o) => o.method === "order" && o.args[0] === "vehicle_id"))).toBe(true);
    expect(reads[1]!.ops.find((o) => o.method === "range")?.args).toEqual([1_000, 1_999]);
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
