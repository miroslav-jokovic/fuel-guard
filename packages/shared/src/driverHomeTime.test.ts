import { describe, expect, it } from "vitest";
import { driverHomeTime } from "./driverHomeTime.js";

const now = new Date("2026-12-04T15:00:00Z");
const p = (startAt: string, expectedReturnAt: string, endAt: string | null = null, canceledAt: string | null = null) =>
  ({ startAt, expectedReturnAt, endAt, canceledAt });

describe("driverHomeTime (DF-18, D-HT21)", () => {
  it("names the live period by the one shared state, and the latest that ended", () => {
    expect(driverHomeTime([
      p("2026-11-01T12:00:00Z", "2026-11-04T12:00:00Z", "2026-11-04T10:00:00Z"),
      p("2026-12-06T12:00:00Z", "2026-12-10T12:00:00Z"),
      p("2026-11-20T12:00:00Z", "2026-11-24T12:00:00Z", "2026-11-24T18:00:00Z"),
    ], now)).toEqual({
      current: { state: "scheduled", startAt: "2026-12-06T12:00:00Z", expectedReturnAt: "2026-12-10T12:00:00Z" },
      last: { startAt: "2026-11-20T12:00:00Z", endAt: "2026-11-24T18:00:00Z" },
    });
  });
  it("calls a period past its return overdue, and never counts a canceled one as last home", () => {
    const r = driverHomeTime([
      p("2026-11-28T12:00:00Z", "2026-12-03T12:00:00Z"),
      p("2026-11-25T12:00:00Z", "2026-11-26T12:00:00Z", null, "2026-11-25T09:00:00Z"),
    ], now);
    expect(r).toEqual({ current: { state: "overdue", startAt: "2026-11-28T12:00:00Z", expectedReturnAt: "2026-12-03T12:00:00Z" }, last: null });
    expect(driverHomeTime([], now)).toEqual({ current: null, last: null });
  });
});
