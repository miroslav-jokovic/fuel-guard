import { describe, expect, it } from "vitest";
import { brokerMailReadSchema, normaliseReadReference, readAsks, readReferenceTokens } from "./brokerMailReadContract.js";

describe("the broker mail read (BMW-4)", () => {
  it("turns a reference into the token the matcher compares, dropping a label in front of it", () => {
    expect(normaliseReadReference("Load# 576-832-035")).toBe("576832035");
    expect(normaliseReadReference("PO: 4471-22")).toBe("447122");
    expect(normaliseReadReference("Order No. 0139449")).toBe("0139449");
    expect(normaliseReadReference("ld828290")).toBe("LD828290");
    // A label word that IS the number's start, with no separator, is kept.
    expect(normaliseReadReference("PO12345")).toBe("PO12345");
  });

  it("drops what is too short or too long to be a load number, and repeats", () => {
    expect(normaliseReadReference("PO 7")).toBeNull();
    expect(normaliseReadReference("https://track.example.com/abc/def/ghi/jkl")).toBeNull();
    expect(readReferenceTokens(["576832035", "Load# 576832035", "x", "LD828290"])).toEqual(["576832035", "LD828290"]);
  });

  it("keeps other only when nothing more specific is asked", () => {
    expect(readAsks(["other", "eta", "eta"])).toEqual(["eta"]);
    expect(readAsks(["other"])).toEqual(["other"]);
    expect(readAsks([])).toEqual([]);
  });

  it("refuses an answer outside the closed lists", () => {
    const ok = { kind: "load", asks: ["eta"], urgency: "high", references: [] };
    expect(brokerMailReadSchema.safeParse(ok).success).toBe(true);
    expect(brokerMailReadSchema.safeParse({ ...ok, asks: ["send_money"] }).success).toBe(false);
    expect(brokerMailReadSchema.safeParse({ ...ok, urgency: "asap" }).success).toBe(false);
    expect(brokerMailReadSchema.safeParse({ ...ok, extra: 1 }).success).toBe(false);
    expect(brokerMailReadSchema.safeParse({ ...ok, references: ["1", "2", "3", "4", "5", "6"] }).success).toBe(false);
  });
});
