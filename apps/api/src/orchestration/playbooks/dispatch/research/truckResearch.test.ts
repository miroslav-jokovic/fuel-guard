import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUnknown, type DispatchBoardRow } from "@silvicom/shared";

const reads = vi.hoisted(() => ({
  board: vi.fn(),
  clocks: vi.fn(),
  segments: vi.fn(),
  matched: vi.fn(),
  tms: vi.fn(),
}));
vi.mock("../../../../modules/livemap/index.js", () => ({ readBoardRows: reads.board }));
vi.mock("../../../../modules/samsara/index.js", () => ({ readHosClocksWithCycle: reads.clocks, readDutySegments: reads.segments }));
vi.mock("../../../../modules/fleetpal/index.js", () => ({ readMatchedUnitIds: reads.matched }));
vi.mock("../../../../modules/mcleod/index.js", () => ({ getTmsIntegrationStatus: reads.tms }));

const { readFleetResearch, MIRROR_QUIET_WINDOW_MS } = await import("./truckResearch.js");

const ORG = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-11T15:00:00.000Z");
const admin = {} as SupabaseClient;
const H = 3_600_000;

// Planted rows: no real truck, driver or load (the repository is public).
const row = (o: Partial<DispatchBoardRow> = {}): DispatchBoardRow => ({
  vehicleId: "v-1", unitNumber: "501", inShop: false, fleetCode: null,
  driver: { id: "d-1", name: "Planted Driver" }, coDriver: { id: "d-2", name: "Planted Second" },
  hos: null,
  position: { place: "Joliet, IL, 60431", lat: 41.5, lng: -88.1, speedMph: 0, sampledAt: "2026-12-11T14:58:00Z", ageSeconds: 120 },
  fuelPercent: null, current: null, trailerId: "t-1", next: null, eta: null, onTime: "unknown",
  available: { place: "Joliet, IL", city: "Joliet", state: "IL", postalCode: null, lat: 41.5, lng: -88.1, at: NOW.toISOString(), basis: "now" },
  milesLeft: null,
  warnings: [{ unit: "truck", kind: "oil", verdict: "due", dueOn: "2026-12-20", milesLeft: null }],
  noteMentions: [], homeTimes: [],
  flags: { lateRisk: false, noNextLoad: false, emptyNow: true, hosLow: false, noGps: false, warningUrgent: false, homeTimeUrgent: false },
  ...o,
});
const clock = { status: "driving", driveRemainingMs: 5 * H, shiftRemainingMs: 7 * H, cycleRemainingMs: 30 * H, breakRemainingMs: 3 * H,
  cycleTomorrowMs: null, cycleStartedAt: null, fetchedAt: "2026-12-11T14:59:00.000Z" };

beforeEach(() => {
  vi.clearAllMocks();
  reads.board.mockResolvedValue({ rows: [row()], uncoveredCount: 0, hosAsOf: null, today: "2026-12-11" });
  reads.clocks.mockResolvedValue(new Map([["d-1", clock], ["d-2", { ...clock, driveRemainingMs: 11 * H }]]));
  reads.segments.mockResolvedValue([{ driverId: "d-1", status: "driving", startedAt: "2026-12-11T07:00:00Z", endedAt: null, writtenAt: "2026-12-11T07:01:00Z" }]);
  reads.matched.mockResolvedValue({ vehicleIds: new Set(["v-1"]), trailerIds: new Set<string>() });
  reads.tms.mockResolvedValue({ enabled: true, hasToken: true, tokenPrefix: null, lastSyncedAt: "2026-12-11T14:59:30Z", rosterMaster: false });
});

describe("readFleetResearch (RES-1, RES-3, RES-6, RES-7 read halves)", () => {
  it("answers each unit per truck from one board read, both seats' hours apart, and asks only for this org", async () => {
    const a = await readFleetResearch(admin, ORG, NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    const t = a[0]!;
    expect(t.vehicleId).toBe("v-1");
    expect(isUnknown(t.truckState)).toBe(false);
    if (isUnknown(t.driverHours)) throw new Error(t.driverHours.unknownWhy);
    expect(t.driverHours.map((d) => [d.driverId, !isUnknown(d.clock) && d.clock.driveLeftMs])).toEqual([["d-1", 5 * H], ["d-2", 11 * H]]);
    expect(t.driverHours[1]!.dutyPeriods).toEqual([]);
    if (isUnknown(t.unitShop)) throw new Error(t.unitShop.unknownWhy);
    expect(t.unitShop.truck.pmDue.map((w) => w.kind)).toEqual(["oil"]);
    expect(t.unitShop.trailer && isUnknown(t.unitShop.trailer)).toBe(true);
    for (const fn of [reads.board, reads.clocks, reads.segments, reads.matched, reads.tms]) expect(fn.mock.calls[0]![1]).toBe(ORG);
    expect(reads.segments.mock.calls[0]!.slice(2)).toEqual([["d-1", "d-2"], "2026-12-03T15:00:00.000Z", NOW.toISOString()]);
  });

  it("RES-7 is unknown while U46 is unmeasured (board ruling Q2)", async () => {
    expect(MIRROR_QUIET_WINDOW_MS).toBeNull();
    const a = await readFleetResearch(admin, ORG, NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    const b = a[0]!.bookedState;
    expect(isUnknown(b) && b.unknownWhy).toMatch(/U46/);
  });

  it("is unknown as a whole only when the board cannot be read", async () => {
    reads.board.mockRejectedValue(new Error("statement timeout"));
    const a = await readFleetResearch(admin, ORG, NOW);
    expect(isUnknown(a) && a.unknownWhy).toBe("the dispatch board's rows could not be read: statement timeout");
  });

  it("a failed side read makes only its own unit unknown (D-DSW81)", async () => {
    reads.clocks.mockRejectedValue(new Error("down"));
    reads.matched.mockRejectedValue(new Error("down"));
    const a = await readFleetResearch(admin, ORG, NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    const t = a[0]!;
    expect(isUnknown(t.driverHours) && t.driverHours.unknownWhy).toMatch(/HOS clocks could not be read/);
    expect(isUnknown(t.unitShop) && t.unitShop.unknownWhy).toMatch(/FleetPal/);
    expect(isUnknown(t.truckState)).toBe(false);
  });

  it("failed duty periods leave the clocks standing and mark only the periods unknown", async () => {
    reads.segments.mockRejectedValue(new Error("timeout"));
    const a = await readFleetResearch(admin, ORG, NOW);
    if (isUnknown(a) || isUnknown(a[0]!.driverHours)) throw new Error("expected hours");
    const d = a[0]!.driverHours[0]!;
    expect(isUnknown(d.clock)).toBe(false);
    expect(isUnknown(d.dutyPeriods)).toBe(true);
  });
});
