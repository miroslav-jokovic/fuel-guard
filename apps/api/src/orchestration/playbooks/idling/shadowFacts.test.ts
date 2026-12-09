import { describe, expect, it } from "vitest";
import { POSITION_FRESH_MS, SAME_PLACE_METERS } from "@silvicom/shared";
import { checkStepFacts, IDLE_MIN_SLACK, type FactRecords, type ShadowActStep } from "./shadowFacts.js";

// D-ORC118: a would-be idling text or call is checked against the records AS OF its instant. Synthetic rows only.
const AT = "2026-12-05T18:00:00.000Z";
const ago = (min: number) => new Date(Date.parse(AT) - min * 60_000).toISOString();
const DRV = "drv-1";
const OTHER = "drv-2";

function step(over: Partial<ShadowActStep> = {}, facts: Record<string, unknown> = {}): ShadowActStep {
  return {
    runId: "run-1", stepKey: "w_notify_driver_first", at: AT, vehicleId: "veh-1", episodeId: "ep-1", driverId: DRV,
    facts: {
      driverId: DRV, unitNumber: "765", idleMinutes: 25, place: "Example Rd",
      gate: {
        hos: { samsaraDriverId: "s-drv-1", dutyStatus: "on_duty", fetchedAt: ago(3) },
        episode: { idleSince: ago(25), latest: { lat: 41.0, lng: -88.0, sampledAt: ago(0.5) } },
        driver: { phone: "+15555550123" },
      },
      ...facts,
    },
    ...over,
  };
}

function records(over: Partial<FactRecords> = {}): FactRecords {
  return {
    vehicles: new Map([["veh-1", { unitNumber: "765", samsaraVehicleId: "s-veh-1" }]]),
    episodes: new Map([["ep-1", { idleSince: ago(25), startedLat: 41.0, startedLng: -88.0 }]]),
    drivers: new Map([[DRV, { samsaraDriverId: "s-drv-1", phone: "(555) 555-0123" }], [OTHER, { samsaraDriverId: "s-drv-2", phone: null }]]),
    pairings: new Map([["s-veh-1", [{ driverSamsaraId: "s-drv-1", startAt: ago(600), endAt: null }]]]),
    duty: new Map([[DRV, [{ status: "on_duty", startedAt: ago(120), endedAt: null }]]]),
    ...over,
  };
}

describe("the wrong-fact check (D-ORC118)", () => {
  it("a would-be text whose every fact matches its records reports nothing", () => {
    expect(checkStepFacts(step(), records())).toEqual([]);
  });

  it("a wrong pairing: the truck was another driver's at that instant — reported with both values and both sources", () => {
    const r = records({ pairings: new Map([["s-veh-1", [
      { driverSamsaraId: "s-drv-1", startAt: ago(600), endAt: ago(60) },
      { driverSamsaraId: "s-drv-2", startAt: ago(60), endAt: null },
    ]]]) });
    expect(checkStepFacts(step(), r)).toEqual([
      expect.objectContaining({ fact: "pairing", verdict: "wrong", used: "s-drv-1", recorded: "s-drv-2", recordedSource: "driver_vehicle_assignments open on the truck at this instant" }),
    ]);
  });

  it("a stale reading: the duty status changed after the HOS read, and the position is older than the freshness bound", () => {
    const r = records({ duty: new Map([[DRV, [
      { status: "on_duty", startedAt: ago(120), endedAt: ago(2) },
      { status: "driving", startedAt: ago(2), endedAt: null },
    ]]]) });
    const stale = step({}, { gate: { hos: { samsaraDriverId: "s-drv-1", dutyStatus: "on_duty", fetchedAt: ago(9) }, episode: { idleSince: ago(25), latest: { lat: 41.0, lng: -88.0, sampledAt: new Date(Date.parse(AT) - POSITION_FRESH_MS - 60_000).toISOString() } }, driver: { phone: "+15555550123" } } });
    const found = checkStepFacts(stale, r);
    expect(found.map((f) => [f.fact, f.used, f.recorded])).toEqual([
      ["duty_status", "on_duty", "driving"],
      ["place", expect.stringContaining("sampled"), expect.stringContaining("older than")],
    ]);
    expect(found[0]).toMatchObject({ usedSource: expect.stringContaining("gate.hos.dutyStatus"), recordedSource: `hos_duty_segments as written by this instant, from ${ago(2)}` });
  });

  it("the log as it stood: a segment the collector wrote after the step is not what the step could have seen (12-09 01:42Z)", () => {
    const r = records({ duty: new Map([[DRV, [
      { status: "off_duty", startedAt: ago(120), endedAt: ago(2), writtenAt: ago(110) },
      { status: "on_duty", startedAt: ago(2), endedAt: null, writtenAt: new Date(Date.parse(AT) + 43 * 60_000).toISOString() },
    ]]]) });
    const used = step({}, { gate: { hos: { samsaraDriverId: "s-drv-1", dutyStatus: "off_duty", fetchedAt: ago(2) }, episode: { idleSince: ago(25), latest: { lat: 41.0, lng: -88.0, sampledAt: ago(0.5) } }, driver: { phone: "+15555550123" } } });
    expect(checkStepFacts(used, r).filter((f) => f.fact === "duty_status")).toEqual([]);
    const none = records({ duty: new Map([[DRV, [{ status: "on_duty", startedAt: ago(2), endedAt: null, writtenAt: new Date(Date.parse(AT) + 60_000).toISOString() }]]]) });
    expect(checkStepFacts(used, none).filter((f) => f.fact === "duty_status")).toEqual([expect.objectContaining({ verdict: "unverified" })]);
  });

  it("the phone is judged by the send's own door at that instant; without it, a different current number is unverified, not wrong", () => {
    const later = records({ drivers: new Map([[DRV, { samsaraDriverId: "s-drv-1", phone: "+15555550999" }]]) });
    expect(checkStepFacts(step({ targetPhone: "+15555550123" }), later).filter((f) => f.fact === "phone")).toEqual([]);
    expect(checkStepFacts(step({ targetPhone: "+15555550777" }), later).filter((f) => f.fact === "phone")).toEqual([expect.objectContaining({ verdict: "wrong", recorded: "+15555550777" })]);
    expect(checkStepFacts(step(), later).filter((f) => f.fact === "phone")).toEqual([expect.objectContaining({ verdict: "unverified" })]);
  });

  it("another driver's facts on this truck: the step's driver, the facts' driver and the HOS driver must be one person", () => {
    const found = checkStepFacts(step({ driverId: OTHER }), records());
    expect(found).toEqual([expect.objectContaining({ fact: "driver", used: OTHER, recorded: DRV })]);
    const hos = checkStepFacts(step({}, { gate: { hos: { samsaraDriverId: "s-drv-2", dutyStatus: "on_duty" }, episode: { idleSince: ago(25), latest: { lat: 41, lng: -88, sampledAt: ago(0.5) } } } }), records());
    expect(hos.map((f) => f.fact)).toContain("driver");
  });

  it("the truck, the idle minutes and the place each against their own record", () => {
    const off = 0.01; // ~1.1 km of latitude: far past SAME_PLACE_METERS
    const found = checkStepFacts(step({}, {
      unitNumber: "766",
      idleMinutes: 25 + IDLE_MIN_SLACK + 1,
      gate: { hos: { samsaraDriverId: "s-drv-1", dutyStatus: "on_duty" }, episode: { idleSince: ago(25), latest: { lat: 41.0 + off, lng: -88.0, sampledAt: ago(0.5) } }, driver: { phone: "+15555550123" } },
    }), records());
    expect(found.map((f) => f.fact)).toEqual(["truck", "idle_minutes", "place"]);
    expect(found[2]!.recordedSource).toContain(`SAME_PLACE_METERS ${SAME_PLACE_METERS}`);
  });

  it("idle minutes within the slack are the same fact; a record holding nothing for the instant is unverified, not wrong", () => {
    expect(checkStepFacts(step({}, { idleMinutes: 25 + IDLE_MIN_SLACK - 0.5 }), records())).toEqual([]);
    const found = checkStepFacts(step(), records({ pairings: new Map(), duty: new Map() }));
    expect(found.map((f) => [f.fact, f.verdict])).toEqual([["pairing", "unverified"], ["duty_status", "unverified"]]);
  });

  it("a phone that is not the driver's number on record is reported, and named as the current value", () => {
    const found = checkStepFacts(step({}, { gate: { hos: { samsaraDriverId: "s-drv-1", dutyStatus: "on_duty" }, episode: { idleSince: ago(25), latest: { lat: 41, lng: -88, sampledAt: ago(0.5) } }, driver: { phone: "+15555550999" } } }), records());
    expect(found).toEqual([expect.objectContaining({ fact: "phone", recordedSource: "drivers.phone (current; no history is kept)" })]);
  });
});
