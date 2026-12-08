import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { UnitWorkOrderIndex } from "../../../modules/fleetpal/index.js";

// `readTruckTireJobs` is the one reader of "when did the shop work on this truck's tires" for the `tires` hold and the
// repair worker's dead-sensor hand-off (D-RW44); FleetPal's own read is mocked, synthetic ids only.
// The spy records calls only; a stub function answers them, because a spy that itself returns a rejected promise leaves
// a second, unhandled copy of the rejection behind and fails the test that expects it.
let answer: () => Promise<UnitWorkOrderIndex> = () => Promise.resolve({ vehiclesInFleetpal: new Set(), trailersInFleetpal: new Set(), orders: [] });
const readWorkOrdersOnUnits = vi.fn();
vi.mock("../../../modules/fleetpal/index.js", () => ({
  readWorkOrdersOnUnits: (...args: unknown[]) => {
    readWorkOrdersOnUnits(...args);
    return answer();
  },
}));
const { readTruckTireJobs } = await import("./world.js");

const ORG = "00000000-0000-4000-8000-0000000000a1";
const T1 = "00000000-0000-4000-8000-0000000000c1";
const T2 = "00000000-0000-4000-8000-0000000000c2";
const admin = {} as SupabaseClient;

const order = (vehicleId: string | null, openedAt: string, jobs: string[], jobDescriptions: Array<string | null>) =>
  ({ vehicleId, trailerId: null, openedAt, jobs, jobDescriptions }) as unknown as UnitWorkOrderIndex["orders"][number];

beforeEach(() => readWorkOrdersOnUnits.mockReset());

describe("readTruckTireJobs", () => {
  it("keeps the tire jobs by truck, read from a job's name or its description, and drops the rest", async () => {
    answer = async () => ({
      vehiclesInFleetpal: new Set([T1, T2]),
      trailersInFleetpal: new Set(),
      orders: [
        order(T1, "2026-12-01T10:00:00.000Z", ["Replace tire"], [null]),
        order(T1, "2026-12-03T10:00:00.000Z", ["Oil change"], ["drain and refill"]),
        // A nameless job is missing from `jobs` but its description is still listed: it counts.
        order(T1, "2026-12-05T10:00:00.000Z", ["PM service"], ["PM A", "refitted TPMS sensor"]),
        order(T2, "2026-12-02T10:00:00.000Z", ["Brakes"], ["flat spot on drum"]),
        order(null, "2026-12-02T10:00:00.000Z", ["Replace tire"], [null]),
      ],
    });
    const out = await readTruckTireJobs(admin, ORG, [T1, T2, T1], "2026-11-24T00:00:00.000Z", "2026-12-08T00:00:00.000Z");
    expect(Object.fromEntries(out)).toEqual({
      [T1]: ["2026-12-01T10:00:00.000Z", "2026-12-05T10:00:00.000Z"],
      [T2]: ["2026-12-02T10:00:00.000Z"],
    });
    expect(readWorkOrdersOnUnits).toHaveBeenCalledWith(admin, ORG, { vehicleIds: [T1, T2], trailerIds: [] }, "2026-11-24T00:00:00.000Z", "2026-12-08T00:00:00.000Z");
  });

  it("reads nothing for no trucks", async () => {
    expect((await readTruckTireJobs(admin, ORG, [], "2026-11-24T00:00:00.000Z", "2026-12-08T00:00:00.000Z")).size).toBe(0);
    expect(readWorkOrdersOnUnits).not.toHaveBeenCalled();
  });

  it("a failed FleetPal read fails the caller, never an empty map that would read as 'no tire job'", async () => {
    answer = () => Promise.reject(new Error("fleetpal_units: boom"));
    await expect(readTruckTireJobs(admin, ORG, [T1], "2026-11-24T00:00:00.000Z", "2026-12-08T00:00:00.000Z")).rejects.toThrow("fleetpal_units: boom");
  });
});
