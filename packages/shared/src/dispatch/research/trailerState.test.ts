import { describe, expect, it } from "vitest";
import { isUnknown } from "../unit.js";
import { trailerState, TRAILER_STATE_UNIT, type TrailerRecord } from "./trailerState.js";

const rec = (o: Partial<TrailerRecord> = {}): TrailerRecord => ({
  id: "t-1", unitNumber: "53101", trailerType: "reefer", lengthFt: null, lengthIn: null, ...o,
});
const run = (trailer: TrailerRecord | null) => trailerState({ truckUnitNumber: "501", trailer });

describe("RES-2 trailer_state", () => {
  it("declares its key and version", () => {
    expect(TRAILER_STATE_UNIT).toEqual({ key: "trailer_state", version: 1 });
  });

  it("a typed trailer answers its type; its length is unknown when none is recorded (M20)", () => {
    const a = run(rec());
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a).toMatchObject({ trailerId: "t-1", unitNumber: "53101", type: "reefer" });
    expect(isUnknown(a.lengthFt) && a.lengthFt.unknownWhy).toMatch(/M20/);
  });

  it("is unknown with no trailer paired — not 'bobtail'", () => {
    const a = run(null);
    expect(isUnknown(a) && a.unknownWhy).toMatch(/no trailer is paired/);
  });

  it("is unknown with no type, and with `other`; every other recorded type is an answer", () => {
    expect(isUnknown(run(rec({ trailerType: null })))).toBe(true);
    expect(isUnknown(run(rec({ trailerType: "other" })))).toBe(true);
    for (const t of ["dry_van", "reefer", "flatbed", "tanker", "hopper"]) expect(isUnknown(run(rec({ trailerType: t })))).toBe(false);
  });

  it("is unknown for a type the record's list does not hold", () => {
    expect(isUnknown(run(rec({ trailerType: "V" })))).toBe(true);
  });

  it("takes the length in feet, else inches ÷ 12; zero is not a length", () => {
    const len = (o: Partial<TrailerRecord>) => {
      const a = run(rec(o));
      if (isUnknown(a)) throw new Error(a.unknownWhy);
      return a.lengthFt;
    };
    expect(len({ lengthFt: 53, lengthIn: 600 })).toBe(53);
    expect(len({ lengthIn: 636 })).toBe(53);
    expect(isUnknown(len({ lengthFt: 0 }))).toBe(true);
  });
});
