import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";

// D-ORC35 (ORC-K6): the one suppression, composed from other modules' own reads. Each read is stubbed at its
// module's public door; what is pinned is the order, the rule each hold applies and the answer it gives.
const ORG = "00000000-0000-4000-8000-0000000000aa";
const TRUCK = "00000000-0000-4000-8000-00000000c765";
const DRIVER = "00000000-0000-4000-8000-00000000d001";
const NOW = new Date("2026-12-03T15:00:00Z");

const reads = vi.hoisted(() => ({
  shop: new Map<string, { until: string; followUpId: string }>(),
  fleet: new Map<string, { status: string; windingDown: boolean }>(),
  seats: [] as Array<{ samsaraDriverId: string; dutyStatus: string; fetchedAt: string }>,
  drivers: new Map<string, { id: string }>(),
  calls: [] as string[],
  feedHealth: { feeds: [] as Array<Record<string, unknown>>, alerting: [], error: null as string | null },
}));
vi.mock("../modules/followups/index.js", () => ({ vehicleInShop: async () => (reads.calls.push("shop"), reads.shop) }));
vi.mock("../modules/roster/index.js", () => ({
  readFleetIdentities: async () => (reads.calls.push("fleet"), { byVehicleId: reads.fleet }),
  readSamsaraSubjects: async () => (reads.calls.push("subjects"), { driversBySamsaraId: reads.drivers }),
}));
vi.mock("../modules/samsara/index.js", () => ({
  readHosSeats: async () => (reads.calls.push("seats"), reads.seats),
  readSamsaraFeedHealth: async () => reads.feedHealth,
  samsaraDeferralOf: () => null,
}));

const { sourceFreshness, subjectSuppression } = await import("./opsRails.js");
const ask = (vehicleId: string | null, driverId: string | null) => subjectSuppression({} as SupabaseClient)(ORG, { vehicleId, driverId }, NOW);

beforeEach(() => {
  reads.shop = new Map();
  reads.fleet = new Map([[TRUCK, { status: "active", windingDown: false }]]);
  reads.seats = [];
  reads.drivers = new Map([["sam-1", { id: DRIVER }]]);
  reads.calls = [];
});

describe("subjectSuppression (D-ORC35)", () => {
  it("a truck snoozed in the shop on its desk is in_shop, and nothing else is read", async () => {
    reads.shop.set(TRUCK, { until: "2026-12-05", followUpId: "f1" });
    expect(await ask(TRUCK, DRIVER)).toEqual({ hold: "in_shop", detail: { until: "2026-12-05", followUpId: "f1" } });
    expect(reads.calls).toEqual(["shop"]);
  });

  it("a retired truck, one winding down, or one unknown to the roster is inactive", async () => {
    reads.fleet.set(TRUCK, { status: "retired", windingDown: false });
    expect((await ask(TRUCK, DRIVER))?.hold).toBe("inactive");
    reads.fleet.set(TRUCK, { status: "active", windingDown: true });
    expect((await ask(TRUCK, DRIVER))?.hold).toBe("inactive");
    reads.fleet.clear();
    expect(await ask(TRUCK, DRIVER)).toEqual({ hold: "inactive", detail: { status: null, windingDown: null } });
  });

  it("a driver whose newest ELD status is driving is held (49 CFR 392.80); an older driving status is not", async () => {
    reads.seats = [
      { samsaraDriverId: "sam-1", dutyStatus: "onDuty", fetchedAt: "2026-12-03T14:40:00Z" },
      { samsaraDriverId: "sam-1", dutyStatus: "driving", fetchedAt: "2026-12-03T14:58:00Z" },
      { samsaraDriverId: "sam-2", dutyStatus: "offDuty", fetchedAt: "2026-12-03T14:59:00Z" },
    ];
    expect(await ask(TRUCK, DRIVER)).toEqual({ hold: "driving", detail: { dutyStatusAt: "2026-12-03T14:58:00Z" } });
    reads.seats.push({ samsaraDriverId: "sam-1", dutyStatus: "onDuty", fetchedAt: "2026-12-03T14:59:30Z" });
    expect(await ask(TRUCK, DRIVER)).toBeNull();
  });

  it("a 10-min-old \"on duty\" holds, and no seat for the driver holds: unknown is not \"not driving\" (D-ORC71)", async () => {
    // NOW is 15:00; HOS_FRESH_MS is 10 minutes. 14:49:59 is past it, 14:50:00 is not.
    reads.seats = [{ samsaraDriverId: "sam-1", dutyStatus: "onDuty", fetchedAt: "2026-12-03T14:49:59Z" }];
    expect(await ask(TRUCK, DRIVER)).toEqual({ hold: "duty_unknown", detail: { dutyStatusAt: "2026-12-03T14:49:59Z" } });
    reads.seats = [{ samsaraDriverId: "sam-1", dutyStatus: "onDuty", fetchedAt: "2026-12-03T14:50:00Z" }];
    expect(await ask(TRUCK, DRIVER)).toBeNull();
    reads.seats = [{ samsaraDriverId: "sam-1", dutyStatus: "driving", fetchedAt: "2026-12-03T14:30:00Z" }];
    expect((await ask(TRUCK, DRIVER))?.hold, "a stale driving status is as unknown as any other").toBe("duty_unknown");
    reads.seats = [];
    expect(await ask(TRUCK, DRIVER)).toEqual({ hold: "duty_unknown", detail: { dutyStatusAt: null } });
  });

  it("an action with no truck and no driver reads nothing", async () => {
    expect(await ask(null, null)).toBeNull();
    expect(reads.calls).toEqual([]);
  });
});

describe("sourceFreshness (D-ORC36)", () => {
  it("names each feed as the engine's fact source with its bound, and a read that failed throws rather than reading as fresh", async () => {
    reads.feedHealth = {
      feeds: [{ id: "positions", label: "Truck positions", lastSuccessAt: "2026-12-03T14:59:00Z", targetMs: 600_000, ageMinutes: 1 }],
      alerting: [],
      error: null,
    };
    const read = sourceFreshness({} as SupabaseClient, {} as never);
    expect(await read(ORG, NOW)).toEqual([{ source: "samsara_positions", label: "Truck positions", lastSuccessAt: "2026-12-03T14:59:00Z", targetMs: 600_000 }]);
    reads.feedHealth = { feeds: [], alerting: [], error: "connection reset" };
    await expect(read(ORG, NOW)).rejects.toThrow("feed health: connection reset");
  });
});
