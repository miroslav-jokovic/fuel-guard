import { describe, expect, it } from "vitest";
import { POSITION_FRESH_MS, SAME_PLACE_METERS } from "../idleTexts.js";
import { OPS_POSITION_RECHECK_MIN, POSITION_ACT_MARGIN_MS, positionRecheck } from "./positionRecheck.js";

// D-ORC118, the owner's wrong fact #4 of 12-05 (anonymised place): the decision's sample was 20:31:16, the act 20:33:21.
const USED = { lat: 39.1, lng: -94.6, sampledAt: "2026-12-05T20:31:16Z" };
const ACT = new Date("2026-12-05T20:33:21Z");

describe("positionRecheck (D-ORC118)", () => {
  it("the 12-05 act: the live row still at 20:31:16 is 125 s old, past POSITION_FRESH_MS, and holds position_stale", () => {
    expect(positionRecheck(USED, USED, ACT)).toEqual({ hold: "position_stale", detail: { used: USED, now: USED, ageMs: 125_000, movedMeters: 0 } });
  });

  it("a row sampled exactly POSITION_FRESH_MS − POSITION_ACT_MARGIN_MS before the check passes; a millisecond older holds", () => {
    const at = (ms: number) => ({ ...USED, sampledAt: new Date(ACT.getTime() - ms).toISOString() });
    expect(positionRecheck(USED, at(POSITION_FRESH_MS - POSITION_ACT_MARGIN_MS), ACT)).toBeNull();
    expect(positionRecheck(USED, at(POSITION_FRESH_MS - POSITION_ACT_MARGIN_MS + 1), ACT)?.hold).toBe("position_stale");
  });

  it("the 12-08 act: a row 1 min 59.4 s old at the check holds, because the step it guards lands past POSITION_FRESH_MS", () => {
    const live = { ...USED, sampledAt: new Date(ACT.getTime() - 119_400).toISOString() };
    expect(positionRecheck(USED, live, ACT)?.hold).toBe("position_stale");
  });

  it("a fresh row more than SAME_PLACE_METERS away is position_changed; within it, the truck is still there", () => {
    const fresh = (lat: number) => ({ lat, lng: -94.6, sampledAt: "2026-12-05T20:33:16Z" });
    const deg = (m: number) => m / 111_195; // metres per degree of latitude
    expect(positionRecheck(USED, fresh(39.1 + deg(SAME_PLACE_METERS - 10)), ACT)).toBeNull();
    expect(positionRecheck(USED, fresh(39.1 + deg(SAME_PLACE_METERS + 10)), ACT)?.hold).toBe("position_changed");
  });

  it("no row, or one with no readable time, is position_stale; a hold looks again after one freshness window", () => {
    expect(positionRecheck(USED, null, ACT)).toEqual({ hold: "position_stale", detail: { used: USED, now: null, ageMs: null, movedMeters: null } });
    expect(positionRecheck(USED, { ...USED, sampledAt: "" }, ACT)?.hold).toBe("position_stale");
    expect(OPS_POSITION_RECHECK_MIN).toBe(Math.ceil(POSITION_FRESH_MS / 60_000));
  });
});
