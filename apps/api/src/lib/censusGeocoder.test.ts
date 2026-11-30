import { describe, expect, it } from "vitest";
import { CENSUS_BATCH_MAX, censusGeocodeBatch, parseCensusBatch, parseCensusLine } from "./censusGeocoder.js";

/** Lines in the shape the service answered on 2026-11-30 (values invented). */
const BODY = [
  `"a1","9351 CANAL RD, GULFPORT, MS, 39503","Match","Exact","9351 CANAL RD, GULFPORT, MS, 39503","-89.0912,30.4331","123456","L"`,
  `"b2","2101 W LAKE ST, MELROSE PARK, IL, 60160","Match","Non_Exact","2101 W LAKE ST, MELROSE PARK, IL, 60160","-87.8512,41.8861","654321","R"`,
  `"c3","1 NOWHERE RD, X, IL, 00000","No_Match"`,
  `"d4","5 MAIN ST, Y, TX, 75001","Tie"`,
  ``,
].join("\n");

describe("the Census batch answer", () => {
  it("reads each matched address as lat/lng with its match type", () => {
    const m = parseCensusBatch(BODY);
    expect(m.get("a1")).toEqual({ lat: 30.4331, lng: -89.0912, exact: true });
    expect(m.get("b2")).toEqual({ lat: 41.8861, lng: -87.8512, exact: false });
  });
  it("⚠ a no-match and a tie are absent, never a point at 0,0", () => {
    const m = parseCensusBatch(BODY);
    expect(m.has("c3")).toBe(false);
    expect(m.has("d4")).toBe(false);
    expect(m.size).toBe(2);
  });
  it("a comma inside a quoted field does not shift the columns", () => {
    expect(parseCensusLine(`"x","A, B","Match"`)).toEqual(["x", "A, B", "Match"]);
  });
});

describe("the request", () => {
  it("posts one CSV file with the current benchmark and a timeout", async () => {
    let sent: { url: string; init: RequestInit } | null = null;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent = { url, init };
      return new Response(BODY, { status: 200 });
    }) as unknown as typeof fetch;
    const m = await censusGeocodeBatch([{ id: "a1", street: "9351 Canal Rd", city: "Gulfport", state: "MS", zip: "39503" }], fetchImpl);
    expect(m.size).toBe(2);
    expect(sent!.url).toContain("geocoding.geo.census.gov/geocoder/locations/addressbatch");
    const form = sent!.init.body as FormData;
    expect(form.get("benchmark")).toBe("Public_AR_Current");
    expect(await (form.get("addressFile") as Blob).text()).toBe("a1,9351 Canal Rd,Gulfport,MS,39503");
    expect(sent!.init.signal).toBeInstanceOf(AbortSignal);
  });
  it("⚠ a failed answer throws — the caller must not record it as 'no match'", async () => {
    const fetchImpl = (async () => new Response("busy", { status: 503 })) as unknown as typeof fetch;
    await expect(censusGeocodeBatch([{ id: "a", street: "s", city: "c", state: "IL", zip: "1" }], fetchImpl)).rejects.toThrow("503");
  });
  it("refuses more than one file's worth rather than letting the service truncate it", async () => {
    const many = Array.from({ length: CENSUS_BATCH_MAX + 1 }, (_, i) => ({ id: String(i), street: "s", city: "c", state: "IL", zip: "1" }));
    await expect(censusGeocodeBatch(many, (async () => new Response("")) as unknown as typeof fetch)).rejects.toThrow("exceed");
  });
  it("an empty list never calls out", async () => {
    let called = false;
    await censusGeocodeBatch([], (async () => { called = true; return new Response(""); }) as unknown as typeof fetch);
    expect(called).toBe(false);
  });
});
