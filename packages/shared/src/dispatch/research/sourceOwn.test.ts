import { describe, expect, it } from "vitest";
import { loadPostingSchema } from "../externalLoadContract.js";
import { isUnknown, UNKNOWN_WHY_MAX } from "../unit.js";
import { ownPosting, sourceOwn, SOURCE_OWN_UNIT, type OwnOpenLoad } from "./sourceOwn.js";

const READ_AT = "2026-12-11T15:00:00.000Z";

// Written by hand: no real load, customer or broker (the repository is public).
const load = (o: Partial<OwnOpenLoad> = {}): OwnOpenLoad => ({
  id: "l-1", ref: "900001", status: "pending_approval", externalStatus: "A", customerCode: "CUST01", customerName: "Example Foods",
  brokerRef: "BR-1", commodity: "Dry goods", weightLbs: 42000, pieces: 22, hazmat: false, equipment: "reefer",
  createdAt: "2026-12-10T12:00:00Z",
  stops: [
    { seq: 2, kind: "dropoff", name: "Receiver", city: "Dayton", state: "OH", postalCode: "45402", appointmentStart: "2026-12-13T08:00:00Z", appointmentEnd: null, lat: 39.76, lon: -84.19 },
    { seq: 1, kind: "pickup", name: "Shipper", city: "Peoria", state: "IL", postalCode: "61602", appointmentStart: "2026-12-12T08:00:00Z", appointmentEnd: "2026-12-12T12:00:00Z", lat: 40.69, lon: -89.59 },
  ],
  ...o,
});

describe("RES-8 source_own", () => {
  it("declares its key and version", () => {
    expect(SOURCE_OWN_UNIT).toEqual({ key: "source_own", version: 1 });
  });

  it("turns an open load into a posting the shared contract accepts, stops in order, coordinates as lng", () => {
    const p = ownPosting(load(), READ_AT);
    expect(loadPostingSchema.parse(p)).toEqual(p);
    expect(p).toMatchObject({ source: "own", sourcePostingId: "l-1", ref: "900001", readAt: READ_AT, brokerRef: "BR-1", hazmat: false });
    expect(p.stops.map((s) => [s.seq, s.kind, s.lng])).toEqual([[1, "pickup", -89.59], [2, "dropoff", -84.19]]);
  });

  it("never reads the assigned trailer's type as the trailer the load needs (E49)", () => {
    expect(ownPosting(load({ equipment: "reefer" }), READ_AT).equipmentRequired).toBeNull();
  });

  it("carries no price field (D-RATE7)", () => {
    expect(Object.keys(ownPosting(load(), READ_AT)).some((k) => /rate|price|charge|amount/i.test(k))).toBe(false);
  });

  it("a load with no customer on file has no customer, not an empty one", () => {
    expect(ownPosting(load({ customerCode: null, customerName: null }), READ_AT).customer).toBeNull();
    expect(ownPosting(load({ customerCode: null }), READ_AT).customer).toEqual({ code: null, name: "Example Foods" });
  });

  it("an empty list is an answer, and a list at the cap says it was cut", () => {
    expect(sourceOwn({ ok: true, loads: [], truncated: false }, READ_AT)).toEqual({ postings: [], truncated: false });
    const cut = sourceOwn({ ok: true, loads: [load()], truncated: true }, READ_AT);
    expect(!isUnknown(cut) && cut.truncated).toBe(true);
  });

  it("is unknown when the read failed, with the reason kept to the flow record's room", () => {
    const a = sourceOwn({ ok: false, error: "statement timeout" }, READ_AT);
    expect(isUnknown(a) && a.unknownWhy).toBe("our own open loads could not be read: statement timeout");
    const long = sourceOwn({ ok: false, error: "x".repeat(1000) }, READ_AT);
    expect(isUnknown(long) && long.unknownWhy.length).toBe(UNKNOWN_WHY_MAX);
    expect(isUnknown(sourceOwn({ ok: false, error: "  " }, READ_AT))).toBe(true);
  });
});
