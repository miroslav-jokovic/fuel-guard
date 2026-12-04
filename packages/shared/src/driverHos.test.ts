import { describe, expect, it } from "vitest";
import { BOARD_HOS_STALE_MS } from "./dispatchBoard.js";
import { driverHosState } from "./driverHos.js";

describe("driverHosState (DF-12, D-DA8)", () => {
  const now = new Date("2026-12-04T15:00:00Z");
  const hos = (agoMs: number) => ({
    status: "driving", driveRemainingMs: 1, shiftRemainingMs: 1, cycleRemainingMs: 1, breakRemainingMs: 1,
    fetchedAt: new Date(now.getTime() - agoMs).toISOString(),
  });
  it("is current inside the board's stale window and stale past it — one rule for board and app", () => {
    expect(driverHosState(true, hos(BOARD_HOS_STALE_MS), now)).toBe("current");
    expect(driverHosState(true, hos(BOARD_HOS_STALE_MS + 1), now)).toBe("stale");
  });
  it("tells an unlinked driver from one Samsara has sent nothing for", () => {
    expect(driverHosState(false, null, now)).toBe("not_linked");
    expect(driverHosState(true, null, now)).toBe("no_clock");
  });
});
