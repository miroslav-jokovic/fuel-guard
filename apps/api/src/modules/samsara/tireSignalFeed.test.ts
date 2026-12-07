import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { testEnv } from "../../testing/testEnv.js";
import { syncTireSignals } from "./tireSignalFeed.js";
import type { TireReadingRow } from "./tirePressureFeed.js";

// ORC-T1 v2 T1-6: the contract's poll beside the 0720 fold — temperature and barometer fetched, paired with the
// pressure at the identical instant, each truck folded and written org-scoped.
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const NOW = new Date("2026-12-06T20:00:00Z");
const AT = "2026-12-06T19:58:00.000Z";
const env = testEnv();

/** A Samsara that answers /readings/latest from `rows` by the ids asked, and records each URL. */
function samsara(rows: Array<{ readingId: string; entityId: string; value: number; happenedAtTime: string }>) {
  const urls: URL[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = new URL(String(input));
    urls.push(url);
    const ids = (url.searchParams.get("readingIds") ?? "").split(",");
    return new Response(JSON.stringify({ data: rows.filter((r) => ids.includes(r.readingId)), pagination: { hasNextPage: false } }), { status: 200 });
  }) as typeof fetch;
  return { fetchImpl, urls };
}

const pressure = (position: string, kpa: number, at = AT): TireReadingRow => ({ entityId: "sv-1", position, kpa, at });

describe("syncTireSignals", () => {
  it("asks for every tire's temperature and the barometer, five ids a request, on the readings endpoint only", async () => {
    const s = samsara([]);
    const rec = createSupabaseRecorder({ tables: { vehicles: [], tire_sensor_states: [], tire_truck_states: [], tire_signal_episodes: [] } });
    await syncTireSignals(rec.client, env, ORG, "tok", [], { fetchImpl: s.fetchImpl, now: NOW });
    const ids = s.urls.flatMap((u) => (u.searchParams.get("readingIds") ?? "").split(","));
    expect(ids).toHaveLength(25);
    expect(ids).toContain("barometerPressure");
    expect(ids).toContain("axle1tirefromleft1temperature");
    expect(s.urls.every((u) => u.pathname === "/readings/latest" && (u.searchParams.get("readingIds") ?? "").split(",").length <= 5)).toBe(true);
  });

  it("pairs a temperature only at the pressure's own instant; a flat on a new sensor is recorded, and proves gauge, on its second poll", async () => {
    const s = samsara([
      { readingId: "axle1tirefromleft1temperature", entityId: "sv-1", value: 15, happenedAtTime: AT },
      { readingId: "axle1tirefromleft2temperature", entityId: "sv-1", value: 15, happenedAtTime: "2026-12-06T19:50:00.000Z" },
      { readingId: "barometerPressure", entityId: "sv-1", value: 98.4, happenedAtTime: AT },
    ]);
    const vehicles = [{ id: "veh-1", samsara_vehicle_id: "sv-1", make: "Freightliner", model: "Cascadia", year: 2027 }];
    const first = createSupabaseRecorder({ tables: { vehicles, tire_sensor_states: [], tire_truck_states: [], tire_signal_episodes: [] } });
    const r1 = await syncTireSignals(first.client, env, ORG, "tok", [pressure("axle1tirefromleft1", 4), pressure("axle1tirefromleft2", 700)], { fetchImpl: s.fetchImpl, now: NOW });
    expect(r1).toMatchObject({ trucks: 1, positionsMoved: 2, opened: 0, unpaired: 1 });
    expectOrgScoped(first, ORG);
    const stored = first.writtenRows("tire_sensor_states") as Array<{ position: string; state: unknown }>;
    const truckRow = (first.writtenRows("tire_truck_states") as Array<Record<string, unknown>>)[0]!;
    // one flat reading proves nothing yet (a single reading could be a sensor fault)
    expect(truckRow).toMatchObject({ vehicle_id: "veh-1", encoding: "unknown", encoding_source: "none", baro_kpa: 98.4 });

    const LATER = "2026-12-06T20:03:00.000Z";
    const s2 = samsara([{ readingId: "axle1tirefromleft1temperature", entityId: "sv-1", value: 16, happenedAtTime: LATER }]);
    const second = createSupabaseRecorder({
      tables: { vehicles, tire_sensor_states: stored.map((r) => ({ vehicle_id: "veh-1", position: r.position, state: r.state })), tire_truck_states: [truckRow], tire_signal_episodes: [] },
    });
    const r2 = await syncTireSignals(second.client, env, ORG, "tok", [pressure("axle1tirefromleft1", 4, LATER)], { fetchImpl: s2.fetchImpl, now: NOW });
    expect(r2).toMatchObject({ opened: 1, invalidStates: 0 });
    expect(second.writtenRows("tire_signal_episodes")).toEqual([expect.objectContaining({ org_id: ORG, vehicle_id: "veh-1", kind: "flat", positions: ["axle1tirefromleft1"] })]);
    // the second flat reading near zero, with a live temperature, proves a gauge sensor
    expect(second.writtenRows("tire_truck_states")[0]).toMatchObject({ encoding: "gauge", encoding_source: "observed_flat" });
    expectOrgScoped(second, ORG);
  });

  it("a Samsara vehicle not in the roster is skipped (the 0720 fold counts it), and nothing is written for it", async () => {
    const rec = createSupabaseRecorder({ tables: { vehicles: [], tire_sensor_states: [], tire_truck_states: [], tire_signal_episodes: [] } });
    const r = await syncTireSignals(rec.client, env, ORG, "tok", [pressure("axle1tirefromleft1", 700)], { fetchImpl: samsara([]).fetchImpl, now: NOW });
    expect(r.trucks).toBe(0);
    expect(rec.writtenRows("tire_sensor_states")).toEqual([]);
  });
});

describe("syncTirePressure — the contract's fold runs after the 0720 one and never costs it", () => {
  it("a failure in the new fold is reported on the result; the 0720 baselines are still written", async () => {
    const { syncTirePressure } = await import("./tirePressureFeed.js");
    const s = samsara([{ readingId: "axle1tirefromleft1pressure", entityId: "sv-1", value: 700, happenedAtTime: AT }]);
    const rec = createSupabaseRecorder({
      tables: {
        vehicles: [{ id: "veh-1", samsara_vehicle_id: "sv-1", make: null, model: null, year: null }],
        tire_pressure_baselines: [],
        tire_pressure_episodes: [],
        tire_sensor_states: { error: { message: "relation does not exist" } },
        tire_truck_states: [],
        tire_signal_episodes: [],
      },
    });
    const r = await syncTirePressure(rec.client, env, ORG, { fetchImpl: s.fetchImpl, tokenOverride: "tok", now: NOW });
    expect(r.signals).toEqual({ error: expect.stringContaining("tire_sensor_states") });
    expect(rec.writtenRows("tire_pressure_baselines")).toHaveLength(1);
  });
});
