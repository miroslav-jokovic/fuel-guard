import { describe, expect, it } from "vitest";
import type { BreakdownDetail, RepairsFacts } from "@silvicom/shared";
import { caseChip, shopSearchInputOf } from "./shopsGather.js";

// RW-R4: what repair search is asked with — the case's own answers first, this turn's research where it is silent,
// and "unknown" kept as unknown (repair search asks; it never assumes an empty trailer or a unit that can move).
const NOW = new Date("2026-12-10T18:00:00.000Z");
const theCase = (over: Partial<BreakdownDetail> = {}): BreakdownDetail => ({
  id: "c-1", unitKind: "truck", vehicleId: "v-1", trailerId: null, status: "open", openedFrom: "stop_lamp", openedByPolicy: "policy:repairs",
  problemChips: [], problemNote: null, canMove: null, loaded: null, hazmat: null, reeferRunning: null, origin: null, chosenShopId: null,
  fleetpalWorkOrderId: null, closeReason: null, closedAt: null, version: 1, createdAt: "2026-12-10T17:00:00.000Z", updatedAt: "2026-12-10T17:00:00.000Z",
  events: [], ...over,
} as BreakdownDetail);
const unit: RepairsFacts["unit"] = { kind: "truck", id: "v-1", unitNumber: "101", driverId: null };
const here: RepairsFacts["position"] = { lat: 41.5, lng: -88.1, place: null, speedMph: 0, engine: "Off", sampledAt: "2026-12-10T17:59:00.000Z" };
const lost: RepairsFacts["position"] = { unknownWhy: "no position" };
const onLoad = (left: string | null): RepairsFacts["load"] => ({ ref: "L1", reefer: true, hazmat: true, leftFirstStopAt: left, nextStop: null });

describe("caseChip (RW-R4)", () => {
  it("a chip named on the case wins; a tire hand-off is tire; else nobody named it", () => {
    expect(caseChip(theCase({ problemChips: ["brakes"] }))).toEqual({ chip: "brakes", from: "case" });
    expect(caseChip(theCase({ openedFrom: "tire_worker" }))).toEqual({ chip: "tire", from: "signal" });
    expect(caseChip(theCase({ openedFrom: "dvir" }))).toEqual({ chip: "other", from: "unnamed" });
  });
});

describe("shopSearchInputOf (RW-R4)", () => {
  it("searches at this turn's position, else at where a person located the case, else not at all", () => {
    expect(shopSearchInputOf(theCase(), unit, here, lost, NOW)).toMatchObject({ input: { position: { lat: 41.5, lng: -88.1, source: "samsara_live" } } });
    const located = theCase({ origin: { lat: 40, lng: -90, source: "manual", at: "2026-12-10T17:30:00.000Z" } });
    expect(shopSearchInputOf(located, unit, lost, lost, NOW)).toMatchObject({ input: { position: { lat: 40, lng: -90, source: "manual" } } });
    expect(shopSearchInputOf(theCase(), unit, lost, lost, NOW)).toMatchObject({ unknownWhy: expect.stringContaining("not known") });
  });

  it("⚠ unknown whether loaded is searched as loaded with unknowns; the case's answer beats McLeod's", () => {
    const ask = (c: BreakdownDetail, l: RepairsFacts["load"]) => (shopSearchInputOf(c, unit, here, l, NOW) as { input: { load: unknown } }).input.load;
    expect(ask(theCase(), lost)).toEqual({ hazmat: null, reeferRunning: null });
    expect(ask(theCase(), onLoad(null))).toBeNull();
    expect(ask(theCase(), onLoad("2026-12-10T12:00:00.000Z"))).toEqual({ hazmat: true, reeferRunning: null });
    expect(ask(theCase({ loaded: true, hazmat: false, reeferRunning: true }), onLoad(null))).toEqual({ hazmat: false, reeferRunning: true });
    expect(ask(theCase({ loaded: false }), onLoad("2026-12-10T12:00:00.000Z"))).toBeNull();
  });
});
