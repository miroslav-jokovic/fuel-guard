import { describe, expect, it } from "vitest";
import {
  breakdownActionSchema,
  openBreakdownSchema,
  shopEditSchema,
} from "./breakdownContract.js";

const TRUCK = "11111111-1111-4111-8111-111111111111";
const FOLLOW = "22222222-2222-4222-8222-222222222222";

describe("opening a breakdown", () => {
  it("a truck needs its truck, a trailer its trailer — never both", () => {
    expect(openBreakdownSchema.safeParse({ unitKind: "truck", vehicleId: TRUCK }).success).toBe(true);
    expect(openBreakdownSchema.safeParse({ unitKind: "truck" }).success).toBe(false);
    expect(openBreakdownSchema.safeParse({ unitKind: "trailer", vehicleId: TRUCK }).success).toBe(false);
  });
  it("'from a follow-up' names the follow-up, and only then", () => {
    expect(openBreakdownSchema.safeParse({ unitKind: "truck", vehicleId: TRUCK, openedFrom: "follow_up", followUpId: FOLLOW }).success).toBe(true);
    expect(openBreakdownSchema.safeParse({ unitKind: "truck", vehicleId: TRUCK, openedFrom: "follow_up" }).success).toBe(false);
    expect(openBreakdownSchema.safeParse({ unitKind: "truck", vehicleId: TRUCK, followUpId: FOLLOW }).success).toBe(false);
  });
});

describe("acting on a breakdown", () => {
  it("a person can only set a manual location — Samsara's are set by the server", () => {
    const r = breakdownActionSchema.safeParse({ action: "located", version: 1, lat: 41.5, lng: -88.1, source: "samsara_live" });
    expect(r.success && !("source" in r.data)).toBe(true);
  });
  it("a closing needs one of the five reasons", () => {
    expect(breakdownActionSchema.safeParse({ action: "closed", version: 3, reason: "repaired_in_shop" }).success).toBe(true);
    expect(breakdownActionSchema.safeParse({ action: "closed", version: 3 }).success).toBe(false);
  });
  it("at most eight chips, and a note of at most 500 characters", () => {
    expect(breakdownActionSchema.safeParse({ action: "described", version: 1, chips: Array(9).fill("tires") }).success).toBe(false);
    expect(breakdownActionSchema.safeParse({ action: "described", version: 1, chips: [], note: "x".repeat(501) }).success).toBe(false);
  });
});

describe("shop edits", () => {
  it("blocking needs a reason; unblocking does not", () => {
    expect(shopEditSchema.safeParse({ edit: "block", reason: "charged for work not done" }).success).toBe(true);
    expect(shopEditSchema.safeParse({ edit: "block" }).success).toBe(false);
    expect(shopEditSchema.safeParse({ edit: "unblock" }).success).toBe(true);
  });
});
