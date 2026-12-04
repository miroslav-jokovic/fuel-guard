import { describe, expect, it } from "vitest";
import { IDLE_HISTORY_DAYS, IDLE_SAME_PLACE_METERS, idleHistoryFacts, type PastIdleStop } from "./idlingWorkerFacts.js";

// ORC-I1 part 4: the 30-day idle history the worker reads (§5 "repeat idlers"). Made-up places only.

const HERE = { lat: 40, lng: -100 };
const stop = (vehicleId: string, driverId: string | null, idleSince: string, idleMinutes: number, at = HERE): PastIdleStop => ({ vehicleId, driverId, idleSince, idleMinutes, ...at });
const NOW = { vehicleId: "v1", driverId: "d1", idleSince: "2026-12-04T10:00:00Z", at: HERE };

describe("idleHistoryFacts (ORC-I1)", () => {
  it("sums the truck and the driver separately, and leaves this stop out", () => {
    const past = [
      stop("v1", "d1", NOW.idleSince, 45), // this stop
      stop("v1", "d1", "2026-12-01T10:00:00Z", 60),
      stop("v1", "d2", "2026-12-02T10:00:00Z", 30),
      stop("v2", "d1", "2026-12-03T10:00:00Z", 90),
    ];
    expect(idleHistoryFacts(past, NOW)).toEqual({ days: IDLE_HISTORY_DAYS, truck: { stops: 2, idleHours: 1.5 }, driver: { stops: 2, idleHours: 2.5 }, truckHereBefore: 2 });
  });

  it("counts a place as the same only within the same-place distance", () => {
    // 0.001° of latitude is ~111 m; 0.01° is ~1.1 km.
    const near = stop("v1", null, "2026-12-01T10:00:00Z", 30, { lat: 40.001, lng: -100 });
    const far = stop("v1", null, "2026-12-02T10:00:00Z", 30, { lat: 40.01, lng: -100 });
    expect(IDLE_SAME_PLACE_METERS).toBeGreaterThan(111);
    expect(IDLE_SAME_PLACE_METERS).toBeLessThan(1100);
    expect(idleHistoryFacts([near, far], NOW).truckHereBefore).toBe(1);
  });

  it("says nothing about a driver when none is known", () => {
    expect(idleHistoryFacts([], { ...NOW, driverId: null }).driver).toBeNull();
  });
});
