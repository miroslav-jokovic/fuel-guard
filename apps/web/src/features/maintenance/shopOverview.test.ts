import { describe, expect, it } from "vitest";
import type { RollupBucketRow, UnitAttentionDto } from "@silvicom/shared";
import { lastAndPrevious, lastTwoMonths, nextMonthAfter, serviceDueCounts, spendDelta } from "./shopOverview";

const money = (n: number) => `$${n.toLocaleString()}`;

describe("the Summary tab's spend window", () => {
  it("is the newest two whole months of the printable window", () => {
    expect(lastTwoMonths({ from: "2025-11-01", to: "2026-10-31" })).toEqual({ from: "2026-09-01", to: "2026-10-31" });
    expect(lastTwoMonths({ from: "2025-02-01", to: "2026-01-31" })).toEqual({ from: "2025-12-01", to: "2026-01-31" });
  });

  it("is the one month when the window holds only one", () => {
    expect(lastTwoMonths({ from: "2026-10-01", to: "2026-10-31" })).toEqual({ from: "2026-10-01", to: "2026-10-31" });
  });

  it("names the month still waiting on the ledger", () => {
    expect(nextMonthAfter("2026-10-31")).toBe("2026-11");
    expect(nextMonthAfter("2026-12-31")).toBe("2027-01");
    expect(nextMonthAfter("2026-02-28")).toBe("2026-03");
  });
});

describe("spendDelta", () => {
  it("says more spend is worse, in dollars", () => {
    expect(spendDelta(246_000, 227_000, money, "September")).toEqual({ direction: "up", tone: "bad", label: "$19,000", against: "more than September" });
    expect(spendDelta(200_000, 227_000, money, "September")).toMatchObject({ direction: "down", tone: "good", label: "$27,000" });
  });

  it("draws no delta when either month has nothing priced", () => {
    expect(spendDelta(null, 1, money, "September")).toBeUndefined();
    expect(spendDelta(1, null, money, "September")).toBeUndefined();
  });
});

describe("lastAndPrevious", () => {
  const b = (key: string) => ({ key }) as RollupBucketRow;
  it("takes the newest bucket as last month and the one before as the comparison", () => {
    expect(lastAndPrevious([b("2026-09"), b("2026-10")])).toEqual({ last: b("2026-10"), prev: b("2026-09") });
    expect(lastAndPrevious([b("2026-10")])).toEqual({ last: b("2026-10"), prev: null });
  });
});

describe("serviceDueCounts", () => {
  const unit = (reasons: UnitAttentionDto["reasons"]): UnitAttentionDto => ({ kind: "tractor", unitId: "u", unitNumber: "1", reasons });
  const pm = (verdict: "due" | "overdue") => ({ kind: "pm" as const, name: "A", pmKind: "miles" as never, verdict, dueOn: null, milesLeft: null });

  it("counts each unit once, overdue when any of its services is overdue", () => {
    expect(
      serviceDueCounts([
        unit([pm("due"), pm("overdue")]),
        unit([pm("due")]),
        unit([{ kind: "defect", count: 1, oldestDetectedAt: null }]),
      ]),
    ).toEqual({ due: 1, overdue: 1 });
  });
});
