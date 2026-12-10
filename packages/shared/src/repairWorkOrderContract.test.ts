import { describe, expect, it } from "vitest";
import { repairStoreSearchQuerySchema, repairWorkOrderGaps } from "./repairWorkOrderContract.js";

/** 0737's `repair_wo_assert_whole`, check for check (audit W#7): what the "Needs details" group names. */
describe("repairWorkOrderGaps", () => {
  const whole = {
    workPlace: "vendor" as const,
    jobLines: [{ componentFleetpalId: "cmp-1", description: "Replace left steer tire", amount: 412.5 }],
    estimate: 412.5,
    bill: null,
  };

  it("a whole order lacks nothing, and a bill's amount stands in for the estimate", () => {
    expect(repairWorkOrderGaps(whole)).toEqual([]);
    expect(
      repairWorkOrderGaps({ ...whole, estimate: null, bill: { invoiceNumber: "A-1", invoiceDate: "2026-12-01", amount: 90, sha256: "a".repeat(64), documentSourceId: "s" } }),
    ).toEqual([]);
  });

  it("names every gap in 0737's order and counts the lines without a component", () => {
    const lines = [
      { componentFleetpalId: null, description: "Brake chamber", amount: null },
      { componentFleetpalId: "cmp-2", description: "Air line", amount: null },
      { componentFleetpalId: null, description: "Slack adjuster", amount: null },
    ];
    expect(repairWorkOrderGaps({ workPlace: null, jobLines: lines, estimate: null, bill: null })).toEqual([
      { kind: "place" },
      { kind: "components", lines: 2 },
      { kind: "amount" },
    ]);
    expect(repairWorkOrderGaps({ ...whole, jobLines: [] })).toEqual([{ kind: "jobLines" }]);
  });
});

describe("repairStoreSearchQuerySchema", () => {
  it("asks for two letters and trims", () => {
    expect(repairStoreSearchQuerySchema.safeParse({ q: " a " }).success).toBe(false);
    expect(repairStoreSearchQuerySchema.parse({ q: " Joliet " })).toEqual({ q: "Joliet" });
  });
});
