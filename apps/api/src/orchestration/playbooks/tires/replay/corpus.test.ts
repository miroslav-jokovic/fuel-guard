import { describe, expect, it } from "vitest";
import { jobAxles, jobKind, makeAnonymiser, packBaro, packTire, unpackBaro, unpackTire } from "./corpus.js";

describe("tire replay corpus helpers", () => {
  const start = Date.parse("2026-01-05T00:00:00Z");

  it("a tire series packs and unpacks exactly, gaps of hours included, and a missing temperature stays missing", () => {
    const rows = [
      { t: start + 5 * 60_000, kpa: 784, tempC: 12 },
      { t: start + 10 * 60_000, kpa: 0, tempC: 0 },
      { t: start + 30 * 3_600_000, kpa: 104, tempC: null },
      { t: start + 30 * 3_600_000 + 60_000, kpa: 1000, tempC: -14 },
    ];
    expect(unpackTire(packTire(rows, start), start)).toEqual(rows);
  });

  it("refuses a pressure off Samsara's 4 kPa step rather than round it", () => {
    expect(() => packTire([{ t: start, kpa: 785, tempC: 10 }], start)).toThrow(/4 kPa/);
  });

  it("the barometer keeps tenths of a kPa", () => {
    const rows = [{ t: start + 60_000, kpa: 98.4 }, { t: start + 31 * 60_000, kpa: 101.3 }];
    expect(unpackBaro(packBaro(rows, start), start)).toEqual(rows);
  });

  it("reads a shop job's kind and axle from its words, a flat before the replacement it led to", () => {
    expect(jobKind("LRO Drive Tire LRO Tire is flat bolt in tire too large to repair replaced with new")).toBe("flat");
    expect(jobKind("Right Front steer tire Driver ran off the road causing the right front steer tire to blow out")).toBe("flat");
    expect(jobKind("RFI Tire Right Front Inside tire on Tractor needs repaired patched")).toBe("repair");
    expect(jobKind("Tires Had Driver stop to have all tires checked for proper air pressure")).toBe("check");
    expect(jobKind("2 steer tires replaced")).toBe("replace");
    expect(jobAxles("2 steer tires replaced")).toBe("steer");
    expect(jobAxles("4 new tires on rear axel")).toBe("drive");
    expect(jobAxles("Tires")).toBeNull();
  });

  it("pseudonyms and date shifts are keyed, stable, and whole weeks", () => {
    const a = makeAnonymiser("k1");
    expect(a.truck("veh-1")).toBe(a.truck("veh-1"));
    expect(a.truck("veh-1")).not.toBe(makeAnonymiser("k2").truck("veh-1"));
    expect(a.truck("veh-1")).toMatch(/^T[0-9a-f]{6}$/);
    expect(a.shiftMs("veh-1") % (7 * 86_400_000)).toBe(0);
  });
});
