import { describe, expect, it } from "vitest";
import type { DispatchBoardLoad } from "../../dispatchBoardContract.js";
import { isUnknown } from "../unit.js";
import { bookedState, BOOKED_STATE_UNIT, type BookedStateInput } from "./bookedState.js";

const NOW = new Date("2026-12-11T15:00:00Z");
const WINDOW = 30 * 60_000; // a test figure: the real one is U46's measurement

const nextLoad = (o: Partial<DispatchBoardLoad> = {}): DispatchBoardLoad => ({
  loadId: "l-2", ref: "100300", status: "dispatched", source: "mcleod", externalStatus: "A", customerName: null,
  dispatcherId: null, driverName: null, trailerUnit: null, lastStop: null, stopsLeft: 2,
  nextStop: { seq: 1, kind: "PU", name: null, city: "Gary", state: "IN", postalCode: null, appointmentStart: "2026-12-12T13:00:00Z", appointmentEnd: null, arrivedAt: null, lat: 41.6, lng: -87.3 },
  ...o,
});

const input = (o: Partial<BookedStateInput> = {}): BookedStateInput => ({
  row: { unitNumber: "501", next: null },
  mirrorPostedAt: new Date(NOW.getTime() - 60_000).toISOString(),
  quietWindowMs: WINDOW,
  ...o,
});

describe("RES-7 booked_state", () => {
  it("declares its key and version", () => {
    expect(BOOKED_STATE_UNIT).toEqual({ key: "booked_state", version: 1 });
  });

  it("nothing next is an answer, and says it was read from the mirror alone", () => {
    expect(bookedState(input(), NOW)).toEqual({ next: null, read: ["mcleod"] });
  });

  it("names McLeod's next load and when its first stop is", () => {
    const a = bookedState(input({ row: { unitNumber: "501", next: nextLoad() } }), NOW);
    if (isUnknown(a)) throw new Error(a.unknownWhy);
    expect(a.next).toEqual({ source: "mcleod", loadId: "l-2", ref: "100300", firstStopAt: "2026-12-12T13:00:00Z" });
  });

  it("is unknown until U46 has measured the quiet window", () => {
    const a = bookedState(input({ quietWindowMs: null }), NOW);
    expect(isUnknown(a) && a.unknownWhy).toMatch(/U46/);
  });

  it("is unknown when the mirror never posted", () => {
    expect(isUnknown(bookedState(input({ mirrorPostedAt: null }), NOW))).toBe(true);
  });

  it("is current at exactly the quiet window, and unknown one millisecond past it", () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    expect(isUnknown(bookedState(input({ mirrorPostedAt: at(WINDOW) }), NOW))).toBe(false);
    expect(isUnknown(bookedState(input({ mirrorPostedAt: at(WINDOW + 1) }), NOW))).toBe(true);
  });
});
