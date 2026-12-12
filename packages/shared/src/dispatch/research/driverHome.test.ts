import { describe, expect, it } from "vitest";
import { isUnknown } from "../unit.js";
import { driverHome, DRIVER_HOME_UNIT, type DriverHomeSeat } from "./driverHome.js";

const seat = (o: Partial<DriverHomeSeat> = {}): DriverHomeSeat => ({
  driverId: "d-1", homeCity: "Peoria", homeState: "il", centres: [{ lat: 40.69, lng: -89.59 }], timeOff: [], ...o,
});

describe("RES-5 driver_home", () => {
  it("declares its key and version", () => {
    expect(DRIVER_HOME_UNIT).toEqual({ key: "driver_home", version: 1 });
  });

  it("places a home at its city's centre; no home time booked is an answer", () => {
    expect(driverHome({ unitNumber: "501", seats: [seat()] })).toEqual({
      drivers: [{ driverId: "d-1", home: { city: "Peoria", state: "IL", lat: 40.69, lng: -89.59 }, timeOff: null }],
    });
  });

  it("names the earliest live home time", () => {
    const a = driverHome({
      unitNumber: "501",
      seats: [seat({ timeOff: [{ startAt: "2026-12-20T12:00:00Z", expectedReturnAt: "2026-12-23T12:00:00Z" }, { startAt: "2026-12-15T12:00:00Z", expectedReturnAt: "2026-12-17T12:00:00Z" }] })],
    });
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.drivers[0]!.timeOff).toEqual({ startsAt: "2026-12-15T12:00:00Z", returnsAt: "2026-12-17T12:00:00Z" });
  });

  it("is unknown with no home city, or no state, on file", () => {
    expect(isUnknown(driverHome({ unitNumber: "501", seats: [seat({ homeCity: null })] }))).toBe(true);
    expect(isUnknown(driverHome({ unitNumber: "501", seats: [seat({ homeCity: "  " })] }))).toBe(true);
    expect(isUnknown(driverHome({ unitNumber: "501", seats: [seat({ homeState: null })] }))).toBe(true);
  });

  it("is unknown when the city table has none of that name, and when it has two; exactly one is an answer", () => {
    const none = driverHome({ unitNumber: "501", seats: [seat({ centres: [] })] });
    expect(isUnknown(none) && none.unknownWhy).toMatch(/not in the city table/);
    const two = driverHome({ unitNumber: "501", seats: [seat({ centres: [{ lat: 1, lng: 1 }, { lat: 2, lng: 2 }] })] });
    expect(isUnknown(two) && two.unknownWhy).toMatch(/names 2 places/);
    expect(isUnknown(driverHome({ unitNumber: "501", seats: [seat()] }))).toBe(false);
  });

  it("is unknown with no driver seated, and for a team when either seat is", () => {
    expect(isUnknown(driverHome({ unitNumber: "501", seats: [] }))).toBe(true);
    expect(isUnknown(driverHome({ unitNumber: "501", seats: [seat(), seat({ driverId: "d-2", homeCity: null })] }))).toBe(true);
  });
});
