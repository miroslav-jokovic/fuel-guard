import { describe, expect, it } from "vitest";
import type { DispatchBoardLoad } from "../../dispatchBoardContract.js";
import { isUnknown } from "../unit.js";
import { truckState, TRUCK_STATE_UNIT, type TruckStateRow } from "./truckState.js";

const NOW = new Date("2026-12-11T15:00:00Z");

const load = (o: Partial<DispatchBoardLoad> = {}): DispatchBoardLoad => ({
  loadId: "l-1", ref: "100200", status: "in_transit", source: "mcleod", externalStatus: "P", customerName: null,
  dispatcherId: null, driverName: null, trailerUnit: null, nextStop: null, lastStop: null, stopsLeft: 1, ...o,
});

const row = (o: Partial<TruckStateRow> = {}): TruckStateRow => ({
  vehicleId: "v-1",
  unitNumber: "501",
  position: { place: "Joliet, IL, 60431", lat: 41.5, lng: -88.1, speedMph: 0, sampledAt: "2026-12-11T14:58:00Z", ageSeconds: 120 },
  current: null,
  available: { place: "Joliet, IL, 60431", city: "Joliet", state: "IL", postalCode: "60431", lat: 41.5, lng: -88.1, at: NOW.toISOString(), basis: "now" },
  milesLeft: null,
  flags: { lateRisk: false, noNextLoad: false, emptyNow: true, hosLow: false, noGps: false, warningUrgent: false, homeTimeUrgent: false },
  ...o,
});

const flags = (o: Partial<TruckStateRow["flags"]>) => ({ ...row().flags, ...o });

describe("RES-1 truck_state", () => {
  it("declares its key and version", () => {
    expect(TRUCK_STATE_UNIT).toEqual({ key: "truck_state", version: 1 });
  });

  it("an empty truck is free where it stands, now, with no miles left", () => {
    const a = truckState(row(), NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.free).toMatchObject({ basis: "now", at: NOW.toISOString(), lat: 41.5 });
    expect(a.currentLoad).toBeNull();
    expect(a.milesLeft).toBe(0);
  });

  it("a loaded truck is free at its last delivery and carries the board's miles left", () => {
    const at = "2026-12-12T09:00:00Z";
    const a = truckState(
      row({ current: load(), milesLeft: 412, available: { ...row().available!, at, basis: "appointment", lat: 39.1, lng: -84.5 } }),
      NOW,
    );
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.currentLoad).toEqual({ loadId: "l-1", ref: "100200" });
    expect(a.free).toMatchObject({ at, basis: "appointment", lat: 39.1 });
    expect(a.milesLeft).toBe(412);
  });

  it("is unknown with no position at all", () => {
    expect(truckState(row({ position: null, flags: flags({ noGps: true }) }), NOW)).toEqual({ unknownWhy: "truck 501: no position" });
  });

  it("is unknown when the position is past the offline bound (the row's noGps), and known just inside it", () => {
    const stale = truckState(row({ flags: flags({ noGps: true }) }), NOW);
    expect(isUnknown(stale) && stale.unknownWhy).toMatch(/older than the offline bound/);
    expect(isUnknown(truckState(row({ flags: flags({ noGps: false }) }), NOW))).toBe(false);
  });

  it("is unknown with no free time, and with a free place that has no coordinates", () => {
    expect(isUnknown(truckState(row({ available: null }), NOW))).toBe(true);
    expect(isUnknown(truckState(row({ available: { ...row().available!, at: null, basis: null } }), NOW))).toBe(true);
    const noPoint = truckState(row({ available: { ...row().available!, lat: null } }), NOW);
    expect(isUnknown(noPoint) && noPoint.unknownWhy).toMatch(/no coordinates/);
  });

  it("a loaded truck's free time one millisecond in the past is a stale estimate; at now it is a time", () => {
    const past = new Date(NOW.getTime() - 1).toISOString();
    const loaded = (at: string) => row({ current: load(), milesLeft: 10, available: { ...row().available!, at, basis: "appointment" } });
    const a = truckState(loaded(past), NOW);
    expect(isUnknown(a) && a.unknownWhy).toMatch(/past appointment/);
    expect(isUnknown(truckState(loaded(NOW.toISOString()), NOW))).toBe(false);
  });

  it("a loaded truck with a stop the board cannot measure keeps its state and answers miles left unknown", () => {
    const a = truckState(row({ current: load(), milesLeft: null, available: { ...row().available!, at: "2026-12-12T09:00:00Z" } }), NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(isUnknown(a.milesLeft)).toBe(true);
  });
});
