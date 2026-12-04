import { describe, expect, it } from "vitest";
import { breakdownActRequestSchema, breakdownOpenRequestSchema } from "./breakdownContract.js";

const T = "22222222-3333-4444-8555-666666666666";

describe("the breakdown API contract (RS5b)", () => {
  it("opens a truck or a trailer, naming a follow-up exactly when opened from one", () => {
    expect(breakdownOpenRequestSchema.safeParse({ unit_kind: "truck", vehicle_id: T, opened_from: "list" }).success).toBe(true);
    expect(breakdownOpenRequestSchema.safeParse({ unit_kind: "trailer", trailer_id: T, opened_from: "follow_up", follow_up_id: T }).success).toBe(true);
    expect(breakdownOpenRequestSchema.safeParse({ unit_kind: "truck", vehicle_id: T, opened_from: "follow_up" }).success).toBe(false);
    expect(breakdownOpenRequestSchema.safeParse({ unit_kind: "truck", trailer_id: T, opened_from: "list" }).success).toBe(false);
    expect(breakdownOpenRequestSchema.safeParse({ unit_kind: "truck", vehicle_id: T, opened_from: "driver_app" }).success).toBe(false);
  });
  it("caps an act's details at 0681's 4 KB, counted in bytes", () => {
    expect(breakdownActRequestSchema.safeParse({ version: 1, action: "note", payload: { note: "é".repeat(2100) } }).success).toBe(false);
    expect(breakdownActRequestSchema.safeParse({ version: 1, action: "note", payload: { note: "ok" } }).success).toBe(true);
    expect(breakdownActRequestSchema.safeParse({ version: 1, action: "opened" }).success).toBe(false);
  });
});
