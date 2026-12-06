import { beforeEach, describe, expect, it, vi } from "vitest";

// ORC-I1 part 4: the worker's five extra facts, each from its owner's reader. A read that fails leaves ITS fact
// unknown and the rest stand — the worker is told unknown, never a guess (D-ORC69).

const reads = vi.hoisted(() => ({
  readFleetIdentities: vi.fn(),
  readIdleTrucks: vi.fn(),
  readPastIdleStops: vi.fn(),
  readTruckLoadPlans: vi.fn(),
  readDriverContactConsents: vi.fn(),
  getEquipmentIdentity: vi.fn(),
}));
vi.mock("../../../modules/roster/index.js", () => ({ readFleetIdentities: reads.readFleetIdentities, getEquipmentIdentity: reads.getEquipmentIdentity, UNNAMED_DRIVER: "Unnamed driver" }));
vi.mock("../../../modules/idle/index.js", () => ({ readIdleTrucks: reads.readIdleTrucks, readPastIdleStops: reads.readPastIdleStops }));
vi.mock("../../../modules/loads/index.js", () => ({ readTruckLoadPlans: reads.readTruckLoadPlans }));
vi.mock("../../../modules/messaging/index.js", () => ({ readDriverContactConsents: reads.readDriverContactConsents }));

const { gatherIdlingWorkerFacts } = await import("./workerFacts.js");

const NOW = new Date("2026-12-04T12:00:00Z");
const SUBJECT = { vehicleId: "v1", driverId: "d1", idleSince: "2026-12-04T11:20:00Z", at: { lat: 40, lng: -100 } };
const admin = {} as never;

beforeEach(() => {
  vi.clearAllMocks();
  reads.readFleetIdentities.mockResolvedValue({
    byVehicleId: new Map([["v1", { fuel: { percent: 41.6, at: "2026-12-04T11:58:00Z" }, driver: { id: "d0", name: "OTHER PERSON" }, coDriver: { id: "d1", name: "MARY-ANN O'NEIL" } }]]),
  });
  reads.readIdleTrucks.mockResolvedValue(new Map([["v1", { hasOptimizedIdle: true }]]));
  reads.readTruckLoadPlans.mockResolvedValue({ byVehicleId: new Map([["v1", { currentTrailerId: "t1" }]]) });
  reads.getEquipmentIdentity.mockResolvedValue({ trailerType: "reefer", isReefer: true });
  reads.readDriverContactConsents.mockResolvedValue(new Map([["d1", { texts: "granted", calls: "none" }]]));
  reads.readPastIdleStops.mockResolvedValue({ stops: [{ vehicleId: "v1", driverId: "d1", idleSince: "2026-12-01T10:00:00Z", idleMinutes: 90, lat: 40, lng: -100 }], truncated: false });
});

describe("gatherIdlingWorkerFacts (ORC-I1)", () => {
  it("reads each fact from its owner, scoped to the run's org, truck and driver", async () => {
    const f = await gatherIdlingWorkerFacts(admin, "org-1", SUBJECT, NOW);
    expect(f).toEqual({
      gatheredAt: NOW.toISOString(),
      fuel: { percent: 41.6, at: "2026-12-04T11:58:00Z" },
      hasOptimizedIdle: true,
      trailer: { type: "reefer", isReefer: true },
      consent: { texts: "granted", calls: "none" },
      history: { days: 30, truck: { stops: 1, idleHours: 1.5 }, driver: { stops: 1, idleHours: 1.5 }, truckHereBefore: 1 },
      // The call's greeting (rung 3): the run's driver's seat (here the co-driver's), the roster's capitals said as a name.
      driverFirstName: "Mary-Ann",
    });
    for (const r of Object.values(reads)) for (const call of r.mock.calls) expect(call[1]).toBe("org-1");
    expect(reads.getEquipmentIdentity).toHaveBeenCalledWith(admin, "org-1", "trailer", "t1");
  });

  it("leaves only the failed read's fact unknown", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    reads.readPastIdleStops.mockRejectedValue(new Error("boom"));
    reads.readDriverContactConsents.mockRejectedValue(new Error("boom"));
    const f = await gatherIdlingWorkerFacts(admin, "org-1", SUBJECT, NOW);
    expect(f.history).toBeNull();
    expect(f.consent).toBeNull();
    expect(f.fuel).toEqual({ percent: 41.6, at: "2026-12-04T11:58:00Z" });
    expect(f.trailer).toEqual({ type: "reefer", isReefer: true });
  });

  it("greets nobody by the roster's placeholder or by another seat's name", async () => {
    reads.readFleetIdentities.mockResolvedValue({ byVehicleId: new Map([["v1", { fuel: null, driver: { id: "d1", name: "Unnamed driver" }, coDriver: null }]]) });
    expect((await gatherIdlingWorkerFacts(admin, "org-1", SUBJECT, NOW)).driverFirstName).toBeNull();
    reads.readFleetIdentities.mockResolvedValue({ byVehicleId: new Map([["v1", { fuel: null, driver: { id: "d9", name: "SOMEONE ELSE" }, coDriver: null }]]) });
    expect((await gatherIdlingWorkerFacts(admin, "org-1", SUBJECT, NOW)).driverFirstName).toBeNull();
  });

  it("asks nothing about a driver when none is on the truck, and has no trailer without a current load", async () => {
    reads.readTruckLoadPlans.mockResolvedValue({ byVehicleId: new Map() });
    const f = await gatherIdlingWorkerFacts(admin, "org-1", { ...SUBJECT, driverId: null }, NOW);
    expect(reads.readDriverContactConsents).not.toHaveBeenCalled();
    expect(f.driverFirstName).toBeNull();
    expect(reads.getEquipmentIdentity).not.toHaveBeenCalled();
    expect(f.consent).toBeNull();
    expect(f.trailer).toBeNull();
  });
});
