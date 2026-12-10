import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FLEETPAL_PAPERWORK_FRESH_MS } from "@silvicom/shared";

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
  segments: [] as Array<{ driverId: string; status: string; startedAt: string; endedAt: string | null; writtenAt: string }>,
  segmentWindow: null as { from: string; to: string } | null,
  calls: [] as string[],
  feedHealth: { feeds: [] as Array<Record<string, unknown>>, alerting: [], error: null as string | null },
  fleetpalSyncedAt: null as string | null,
}));
vi.mock("../modules/fleetpal/index.js", () => ({ readFleetpalPaperworkSyncedAt: async () => reads.fleetpalSyncedAt }));
vi.mock("../modules/followups/index.js", () => ({ vehicleInShop: async () => (reads.calls.push("shop"), reads.shop) }));
vi.mock("../modules/roster/index.js", () => ({
  readFleetIdentities: async () => (reads.calls.push("fleet"), { byVehicleId: reads.fleet }),
  readSamsaraSubjects: async () => (reads.calls.push("subjects"), { driversBySamsaraId: reads.drivers }),
}));
vi.mock("../modules/samsara/index.js", () => ({
  readHosSeats: async () => (reads.calls.push("seats"), reads.seats),
  readDutySegments: async (_a: unknown, _o: string, ids: string[], from: string, to: string) => {
    reads.calls.push("eld");
    reads.segmentWindow = { from, to };
    return reads.segments.filter((s) => ids.includes(s.driverId));
  },
  readSamsaraFeedHealth: async () => reads.feedHealth,
  samsaraDeferralOf: () => null,
}));

const { eldStatusAt, sourceFreshness, subjectSuppression } = await import("./opsRails.js");
const ask = (vehicleId: string | null, driverId: string | null) => subjectSuppression({} as SupabaseClient)(ORG, { vehicleId, driverId }, NOW);

beforeEach(() => {
  reads.shop = new Map();
  reads.fleet = new Map([[TRUCK, { status: "active", windingDown: false }]]);
  reads.seats = [];
  reads.drivers = new Map([["sam-1", { id: DRIVER }]]);
  // The ELD log agrees by default — on duty since the morning, still open — so each test below changes one thing.
  reads.segments = [{ driverId: DRIVER, status: "on_duty", startedAt: "2026-12-03T12:00:00Z", endedAt: null, writtenAt: "2026-12-03T12:00:00Z" }];
  reads.segmentWindow = null;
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

// D-ORC118 (2026-12-06): the four wrong-fact findings of 12-05 (orchestrator-log/2026-12-05-ORC-I2-wrong-fact-check.md),
// anonymised: three were the live clock saying on duty while the ELD log said off duty. Times are the findings' own.
describe("the duty rail holds when the live clock and the ELD log disagree (D-ORC118)", () => {
  const at = (iso: string) => subjectSuppression({} as SupabaseClient)(ORG, { vehicleId: TRUCK, driverId: DRIVER }, new Date(iso));
  const clock = (dutyStatus: string, fetchedAt: string) => (reads.seats = [{ samsaraDriverId: "sam-1", dutyStatus, fetchedAt }]);

  it("12-05 14:44:49 — clock on duty (read 14:42:45), log off duty in force since 00:44: held duty_disagree, nothing acts", async () => {
    clock("onDuty", "2026-12-05T14:42:45Z");
    reads.segments = [{ driverId: DRIVER, status: "off_duty", startedAt: "2026-12-05T00:44:00Z", endedAt: "2026-12-05T15:12:00Z", writtenAt: "2026-12-05T00:44:00Z" }];
    expect(await at("2026-12-05T14:44:49Z")).toEqual({
      hold: "duty_disagree",
      detail: { live: "on_duty", liveAt: "2026-12-05T14:42:45Z", eld: "off_duty", eldSince: "2026-12-05T00:44:00Z", eldUntil: "2026-12-05T15:12:00Z" },
    });
    expect(reads.calls).toEqual(["shop", "fleet", "seats", "subjects", "eld"]);
    expect(reads.segmentWindow).toEqual({ from: "2026-12-04T14:44:49.000Z", to: "2026-12-05T14:44:49.000Z" });
  });

  it("12-05 16:28:49 and 17:09:22 — clock on duty, log off duty since 16:08 (a break the fixed rule excuses): both held", async () => {
    reads.segments = [
      { driverId: DRIVER, status: "on_duty", startedAt: "2026-12-05T13:00:00Z", endedAt: "2026-12-05T16:08:00Z", writtenAt: "2026-12-05T13:00:00Z" },
      { driverId: DRIVER, status: "off_duty", startedAt: "2026-12-05T16:08:00Z", endedAt: "2026-12-05T17:21:00Z", writtenAt: "2026-12-05T16:08:00Z" },
    ];
    clock("onDuty", "2026-12-05T16:27:46Z");
    expect((await at("2026-12-05T16:28:49Z"))?.hold).toBe("duty_disagree");
    clock("onDuty", "2026-12-05T17:07:44Z");
    expect((await at("2026-12-05T17:09:22Z"))?.hold).toBe("duty_disagree");
  });

  it("12-08 23:39 — the message says sleeper (clock read 23:35), the clock and the log both say off duty now: held duty_disagree", async () => {
    const atUsing = (iso: string, dutyUsed: string | null) => subjectSuppression({} as SupabaseClient)(ORG, { vehicleId: TRUCK, driverId: DRIVER, dutyUsed }, new Date(iso));
    clock("offDuty", "2026-12-08T23:38:36Z");
    reads.segments = [{ driverId: DRIVER, status: "off_duty", startedAt: "2026-12-08T13:17:45Z", endedAt: null, writtenAt: "2026-12-08T15:06:10Z" }];
    expect(await atUsing("2026-12-08T23:39:24Z", "sleeper")).toMatchObject({ hold: "duty_disagree", detail: { used: "sleeper", live: "off_duty", eld: "off_duty" } });
    expect(await atUsing("2026-12-08T23:39:24Z", "off_duty")).toBeNull();
    expect(await atUsing("2026-12-08T23:39:24Z", null)).toBeNull();
  });

  it("the log's last word stands when its newest segment closed at the last sync: off duty then, on duty now, held", async () => {
    clock("onDuty", "2026-12-05T14:42:45Z");
    reads.segments = [{ driverId: DRIVER, status: "off_duty", startedAt: "2026-12-05T00:44:00Z", endedAt: "2026-12-05T12:46:00Z", writtenAt: "2026-12-05T00:44:00Z" }];
    expect(await at("2026-12-05T14:44:49Z")).toMatchObject({ hold: "duty_disagree", detail: { eld: "off_duty", eldUntil: "2026-12-05T12:46:00Z" } });
  });

  it("when the clock and the log agree, the message may go; raw and normalised spellings agree with each other", async () => {
    clock("onDuty", "2026-12-05T16:27:46Z");
    reads.segments = [{ driverId: DRIVER, status: "ON_DUTY", startedAt: "2026-12-05T16:10:00Z", endedAt: null, writtenAt: "2026-12-05T16:10:00Z" }];
    expect(await at("2026-12-05T16:28:49Z")).toBeNull();
    clock("offDuty", "2026-12-05T16:27:46Z");
    reads.segments = [{ driverId: DRIVER, status: "off_duty", startedAt: "2026-12-05T16:08:00Z", endedAt: null, writtenAt: "2026-12-05T16:08:00Z" }];
    expect(await at("2026-12-05T16:28:49Z")).toBeNull();
  });

  it("no log segment in the last day is unknown, and holds; a log that says driving holds as driving", async () => {
    clock("onDuty", "2026-12-05T16:27:46Z");
    reads.segments = [];
    expect(await at("2026-12-05T16:28:49Z")).toEqual({ hold: "duty_unknown", detail: { dutyStatusAt: "2026-12-05T16:27:46Z", eld: null } });
    reads.segments = [{ driverId: DRIVER, status: "driving", startedAt: "2026-12-05T16:20:00Z", endedAt: null, writtenAt: "2026-12-05T16:20:00Z" }];
    expect((await at("2026-12-05T16:28:49Z"))?.hold).toBe("driving");
  });

  it("eldStatusAt: the segment in force wins over a newer one that has not begun, and an open one is in force", () => {
    const now = new Date("2026-12-05T16:28:49Z");
    const seg = (status: string, startedAt: string, endedAt: string | null) => ({ driverId: DRIVER, status, startedAt, endedAt, writtenAt: startedAt });
    expect(eldStatusAt([seg("on_duty", "2026-12-05T13:00:00Z", "2026-12-05T16:08:00Z"), seg("off_duty", "2026-12-05T16:08:00Z", null)], now)?.status).toBe("off_duty");
    expect(eldStatusAt([seg("off_duty", "2026-12-05T16:08:00Z", "2026-12-05T17:21:00Z"), seg("on_duty", "2026-12-05T17:21:00Z", null)], now)?.status).toBe("off_duty");
    expect(eldStatusAt([], now)).toBeNull();
  });
});

describe("sourceFreshness (D-ORC36)", () => {
  it("names each feed as the engine's fact source with its bound, and a read that failed throws rather than reading as fresh", async () => {
    reads.feedHealth = {
      feeds: [{ id: "positions", label: "Truck positions", lastSuccessAt: "2026-12-03T14:59:00Z", targetMs: 600_000, ageMinutes: 1 }],
      alerting: [],
      error: null,
    };
    reads.fleetpalSyncedAt = "2026-12-03T14:13:00Z";
    const read = sourceFreshness({} as SupabaseClient, {} as never);
    expect(await read(ORG, NOW)).toEqual([
      { source: "samsara_positions", label: "Truck positions", lastSuccessAt: "2026-12-03T14:59:00Z", targetMs: 600_000 },
      // Lane B audit B#9: FleetPal's paperwork, on the bills matcher's bound.
      { source: "fleetpal", label: "FleetPal work orders", lastSuccessAt: "2026-12-03T14:13:00Z", targetMs: FLEETPAL_PAPERWORK_FRESH_MS },
    ]);
    reads.feedHealth = { feeds: [], alerting: [], error: "connection reset" };
    await expect(read(ORG, NOW)).rejects.toThrow("feed health: connection reset");
  });
});
