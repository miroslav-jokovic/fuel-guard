import { describe, expect, it } from "vitest";
import { isUnknown, unitMeta, unknownAnswer, UNIT_KEY_PATTERN, UNKNOWN_WHY_MAX, type UnitAnswer } from "./unit.js";

describe("isUnknown", () => {
  it("is true for an unknown answer", () => {
    expect(isUnknown({ unknownWhy: "no hours clock for this driver" })).toBe(true);
  });

  it("is false for a known object value", () => {
    const a: UnitAnswer<{ miles: number }> = { miles: 412 };
    expect(isUnknown(a)).toBe(false);
  });

  it("is false for known scalar values, including the falsy ones", () => {
    for (const v of [0, "", false, null, 12, "dry_van"] as UnitAnswer<unknown>[]) expect(isUnknown(v)).toBe(false);
  });

  it("is false when unknownWhy is not a string", () => {
    expect(isUnknown({ unknownWhy: 3 } as unknown as UnitAnswer<number>)).toBe(false);
  });

  it("is false when unknownWhy is only inherited, not own", () => {
    const inherited = Object.create({ unknownWhy: "from the prototype" }) as UnitAnswer<object>;
    expect(isUnknown(inherited)).toBe(false);
  });

  it("narrows the type so the value branch reads its fields", () => {
    const a = { miles: 412 } as UnitAnswer<{ miles: number }>;
    const miles = isUnknown(a) ? -1 : a.miles;
    expect(miles).toBe(412);
  });
});

describe("unknownAnswer", () => {
  it("keeps the reason, trimmed", () => {
    expect(unknownAnswer("  trailer type has no single meaning ")).toEqual({ unknownWhy: "trailer type has no single meaning" });
  });

  it("refuses an empty or blank reason (D-DSW98)", () => {
    expect(() => unknownAnswer("")).toThrow(/D-DSW98/);
    expect(() => unknownAnswer("   ")).toThrow(/D-DSW98/);
  });

  it("length boundaries: the flow record's limit passes, one more fails", () => {
    expect(unknownAnswer("x".repeat(UNKNOWN_WHY_MAX)).unknownWhy).toHaveLength(UNKNOWN_WHY_MAX);
    expect(() => unknownAnswer("x".repeat(UNKNOWN_WHY_MAX + 1))).toThrow(/at most 300/);
  });
});

describe("unitMeta", () => {
  it("accepts a snake_case key and a positive integer version", () => {
    expect(unitMeta("hos_trip_plan", 1)).toEqual({ key: "hos_trip_plan", version: 1 });
  });

  it("key boundaries: 2 and 63 characters pass, 1 and 64 fail", () => {
    expect(UNIT_KEY_PATTERN.test("ab")).toBe(true);
    expect(UNIT_KEY_PATTERN.test("a")).toBe(false);
    expect(UNIT_KEY_PATTERN.test("a" + "b".repeat(62))).toBe(true);
    expect(UNIT_KEY_PATTERN.test("a" + "b".repeat(63))).toBe(false);
  });

  it("refuses a key that starts with a digit or underscore, or has capitals or dashes", () => {
    for (const k of ["1trip", "_trip", "tripMath", "trip-math", "trip math"]) {
      expect(() => unitMeta(k, 1)).toThrow(/must match/);
    }
  });

  it("version boundaries: 1 passes, 0, negatives and fractions fail", () => {
    expect(unitMeta("trip_math", 1).version).toBe(1);
    for (const v of [0, -1, 1.5, Number.NaN]) expect(() => unitMeta("trip_math", v)).toThrow(/positive integer/);
  });
});
