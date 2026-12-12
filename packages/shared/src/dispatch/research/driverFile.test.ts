import { describe, expect, it } from "vitest";
import type { DqRosterCell } from "../../dqFile.js";
import { isUnknown } from "../unit.js";
import { driverFile, DRIVER_FILE_UNIT, type DriverFileSeat } from "./driverFile.js";

const cell = (key: DqRosterCell["key"], o: Partial<DqRosterCell> = {}): DqRosterCell => ({
  key, state: "current", goodUntil: "2027-06-30", daysRemaining: 200, expiryUnknown: false, documentId: null, ...o,
});

const seat = (o: Partial<DriverFileSeat> = {}): DriverFileSeat => ({
  driverId: "d-1", cdl: cell("cdl"), medicalCard: cell("medical_card", { goodUntil: "2027-01-15" }), endorsements: [], twic: [], blocked: false, ...o,
});

const one = (s: DriverFileSeat) => {
  const a = driverFile({ unitNumber: "501", seats: [s] });
  if (isUnknown(a)) throw new Error(a.unknownWhy);
  return a.drivers[0]!;
};

describe("RES-4 driver_file", () => {
  it("declares its key and version", () => {
    expect(DRIVER_FILE_UNIT).toEqual({ key: "driver_file", version: 1 });
  });

  it("answers the CDL's and the medical card's expiry from the DQ file", () => {
    const f = one(seat());
    expect(f.cdlGoodUntil).toBe("2027-06-30");
    expect(f.medicalCardGoodUntil).toBe("2027-01-15");
    expect(f.clearedForDispatch).toBe(true);
  });

  it("an expired card is still an answer — its date; LOG-3 judges it against the delivery", () => {
    expect(one(seat({ medicalCard: cell("medical_card", { state: "expired", goodUntil: "2026-11-01" }) })).medicalCardGoodUntil).toBe("2026-11-01");
  });

  it("a missing CDL, and one on file with no expiry, are unknown", () => {
    expect(isUnknown(one(seat({ cdl: null })).cdlGoodUntil)).toBe(true);
    expect(isUnknown(one(seat({ cdl: cell("cdl", { state: "missing", goodUntil: null }) })).cdlGoodUntil)).toBe(true);
    const noDate = one(seat({ cdl: cell("cdl", { expiryUnknown: true }) })).cdlGoodUntil;
    expect(isUnknown(noDate) && noDate.unknownWhy).toMatch(/records no expiry/);
  });

  it("no endorsement row is unknown, never 'holds none' (M9); one row is the letter and its expiry", () => {
    const none = one(seat()).endorsements;
    expect(isUnknown(none) && none.unknownWhy).toMatch(/M9/);
    expect(one(seat({ endorsements: [{ qualifier: " h ", expiresAt: "2027-03-01" }] })).endorsements).toEqual([{ code: "H", goodUntil: "2027-03-01" }]);
    expect(isUnknown(one(seat({ endorsements: [{ qualifier: null, expiresAt: null }] })).endorsements)).toBe(true);
  });

  it("TWIC: none on file is unknown; the latest dated row wins over an undated one", () => {
    expect(isUnknown(one(seat()).twicGoodUntil)).toBe(true);
    expect(one(seat({ twic: [{ qualifier: null, expiresAt: "2027-01-01" }, { qualifier: null, expiresAt: null }, { qualifier: null, expiresAt: "2028-01-01" }] })).twicGoodUntil).toBe("2028-01-01");
    expect(one(seat({ twic: [{ qualifier: null, expiresAt: null }] })).twicGoodUntil).toBeNull();
  });

  it("licence restrictions are always unknown: none is recorded (M21)", () => {
    const r = one(seat()).restrictions;
    expect(isUnknown(r) && r.unknownWhy).toMatch(/M21/);
  });

  it("a blocked driver is not cleared, and the answer carries no reason (D-DSW70)", () => {
    const f = one(seat({ blocked: true }));
    expect(f.clearedForDispatch).toBe(false);
    expect(JSON.stringify(f)).not.toMatch(/return|violation|cause|reason/i);
  });

  it("is unknown as a whole only with no driver seated; a team answers per driver", () => {
    expect(isUnknown(driverFile({ unitNumber: "501", seats: [] }))).toBe(true);
    const a = driverFile({ unitNumber: "501", seats: [seat(), seat({ driverId: "d-2", blocked: true })] });
    expect(!isUnknown(a) && a.drivers.map((d) => [d.driverId, d.clearedForDispatch])).toEqual([["d-1", true], ["d-2", false]]);
  });
});
