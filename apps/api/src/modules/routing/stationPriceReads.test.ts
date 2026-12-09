import { describe, expect, it } from "vitest";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { readActiveStations, readPlanningPrices, StationReadError, type PlanningPriceRow } from "./stationPriceReads.js";

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const CEILING = 1000; // PostgREST's max_rows: no response carries more, whatever range was asked for

/** 742 stations × 21 daily samples, station-major and newest first — the production shape of 2026-12-09. */
function planningRows(): PlanningPriceRow[] {
  const rows: PlanningPriceRow[] = [];
  for (let s = 0; s < 742; s++)
    for (let d = 0; d < 21; d++)
      rows.push({ station_id: `st-${String(s).padStart(4, "0")}`, net_price: 4 + s / 1000, posted_price: 5, observed_at: new Date(Date.UTC(2026, 11, 9 - d, 12)).toISOString() });
  return rows;
}

/** An RPC fake that answers each `.range(from, to)` the way PostgREST does: never more than CEILING rows. */
function cappedRpc(all: PlanningPriceRow[]) {
  const rec = createSupabaseRecorder({
    rpc: () => {
      const q = rec.queries[rec.queries.length - 1]!;
      const range = q.ops.find((o) => o.method === "range")!.args as [number, number];
      const want = range[1] - range[0] + 1;
      return all.slice(range[0], range[0] + Math.min(want, CEILING));
    },
  });
  return rec;
}

describe("Truck Stops reads page at PostgREST's 1,000-row ceiling (2026-12-09)", () => {
  it("gives every station its latest price when the planning read is fifteen times the ceiling", async () => {
    const all = planningRows();
    const rec = cappedRpc(all);
    const latest = new Map<string, string>();
    let seen = 0;
    await readPlanningPrices(rec.client, ORG, "2026-11-18T00:00:00.000Z", 40, (rows) => {
      seen += rows.length;
      for (const r of rows) if (!latest.has(r.station_id)) latest.set(r.station_id, r.observed_at);
    });
    expect(seen).toBe(all.length);
    expect(latest.size).toBe(742);
    expect(latest.get("st-0741")).toBe("2026-12-09T12:00:00.000Z");
    // Every call is the org's own price function, asked for the org it was given.
    for (const call of rec.rpcs()) {
      expect(call.fn).toBe("fuel_prices_for_planning");
      expect(call.args).toMatchObject({ p_org: ORG, p_product: "diesel", p_cap: 40 });
    }
    expect(rec.rpcs().length).toBe(Math.ceil(all.length / CEILING));
  });

  it("reads the whole registry across pages", async () => {
    const stations = Array.from({ length: 1500 }, (_, i) => ({ id: `st-${i}`, brand: "pilot" }));
    const rec = createSupabaseRecorder({ tables: { fuel_stations: { pages: [stations.slice(0, 1000), stations.slice(1000)] } } });
    expect((await readActiveStations(rec.client, ["pilot"])).length).toBe(1500);
    expect(rec.queries.filter((q) => q.table === "fuel_stations").length).toBe(2);
  });

  it("names the read that failed", async () => {
    const rec = createSupabaseRecorder({ rpc: () => ({ error: { message: "boom" } }) });
    const err = await readPlanningPrices(rec.client, ORG, "2026-11-18T00:00:00.000Z", 40, () => {}).catch((e) => e);
    expect(err).toBeInstanceOf(StationReadError);
    expect(err.scope).toBe("fuel_prices read");
  });
});
