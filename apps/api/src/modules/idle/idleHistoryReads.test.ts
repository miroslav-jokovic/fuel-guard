import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { readPastIdleStops } from "./idleHistoryReads.js";

// ORC-I1 part 4: the idle stops a truck and its driver made in the last 30 days, for the worker's `idle_history`.

const ORG = "org-1";
const row = (vehicle: string, driver: string | null, since: string, minutes = 30) => ({ vehicle_id: vehicle, driver_id: driver, idle_since: since, idle_minutes: minutes, started_lat: 40, started_lng: -100 });

describe("readPastIdleStops (ORC-I1)", () => {
  it("reads the truck's and the driver's stops, org-scoped, and lists a stop both made once", async () => {
    const shared = row("v1", "d1", "2026-12-01T10:00:00Z");
    const rec = createSupabaseRecorder({ tables: { idle_episodes: (q) => ({ data: q.filters().some((f) => f.col === "driver_id") ? [shared, row("v2", "d1", "2026-12-02T10:00:00Z")] : [shared, row("v1", null, "2026-12-03T10:00:00Z")], error: null }) } });
    const out = await readPastIdleStops(rec.client, ORG, { vehicleId: "v1", driverId: "d1" }, "2026-11-04T00:00:00Z");
    expect(out.stops.map((s) => `${s.vehicleId}@${s.idleSince}`).sort()).toEqual(["v1@2026-12-01T10:00:00Z", "v1@2026-12-03T10:00:00Z", "v2@2026-12-02T10:00:00Z"]);
    expect(out.truncated).toBe(false);
    expectOrgScoped(rec, ORG);
    expect(rec.queries).toHaveLength(2);
  });

  it("reads only the truck when no driver is known", async () => {
    const rec = createSupabaseRecorder({ tables: { idle_episodes: [row("v1", null, "2026-12-01T10:00:00Z")] } });
    await readPastIdleStops(rec.client, ORG, { vehicleId: "v1", driverId: null }, "2026-11-04T00:00:00Z");
    expect(rec.queries).toHaveLength(1);
  });

  it("throws on a read error instead of reporting an empty history", async () => {
    const rec = createSupabaseRecorder({ tables: { idle_episodes: { data: null, error: { message: "boom" } } } });
    await expect(readPastIdleStops(rec.client, ORG, { vehicleId: "v1", driverId: null }, "2026-11-04T00:00:00Z")).rejects.toThrow("idle_episodes history: boom");
  });
});
