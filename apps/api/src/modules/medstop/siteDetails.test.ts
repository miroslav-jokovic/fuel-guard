import { describe, it, expect, vi, beforeEach } from "vitest";
import type { MedstopSite } from "@silvicom/shared";
import type { HerePlace } from "../../lib/hereGeocode.js";

const here = vi.hoisted(() => ({ places: [] as HerePlace[], geocoded: null as { lat: number; lng: number } | null, calls: 0 }));
vi.mock("../../lib/hereGeocode.js", () => ({
  hereDiscoverPlaces: async () => (here.calls++, here.places),
  hereGeocode: async () => here.geocoded,
}));
import { clearSiteDetailsCache, matchSite, withSiteDetails } from "./siteDetails.js";

/**
 * A site's phone, hours and miles from HERE (the Q-MSO5 workaround). Cases are the ones measured on the 30
 * sites near ZIP 60601 on 2026-11-30: a wrong phone is worse than none, so only the same business at the same
 * street number and ZIP gives one.
 */
const place = (p: Partial<HerePlace>): HerePlace => ({ title: "", resultType: "place", position: { lat: 41.93, lng: -87.76 }, houseNumber: null, postalCode: null, phone: null, hours: [], ...p });
const site = (p: Partial<MedstopSite>): MedstopSite => ({ id: "S1", name: "", address: null, city: "CHICAGO", state: "IL", zip: null, booked: 0, preferred: false, rating: null, ...p });
const env = { HERE_API_KEY: "k" } as Parameters<typeof withSiteDetails>[0];

beforeEach(() => {
  here.places = [];
  here.geocoded = null;
  here.calls = 0;
  clearSiteDetailsCache();
});

describe("matchSite", () => {
  it("takes the phone and hours of the same business at the same street number and ZIP", () => {
    const d = matchSite(site({ name: "MED-STOP DIVERSEY", address: "5356 W DIVERSEY AVE", zip: "60639" }), [
      place({ title: "Med-Stop", houseNumber: "5356", postalCode: "60639-1234", phone: "+17732831881", hours: ["Mon-Fri: 09:00 - 18:00"] }),
    ]);
    expect(d).toMatchObject({ phone: "+17732831881", hours: ["Mon-Fri: 09:00 - 18:00"] });
  });

  it("gives no phone for another business in the same building — the address still places the site", () => {
    const d = matchSite(site({ name: "MED-STOP O`HARE", address: "9950 LAWRENCE AVE STE 403", zip: "60176" }), [
      place({ title: "O'Hare Tech Center Schiller Park", houseNumber: "9950", postalCode: "60176", phone: "+17085394017" }),
    ]);
    expect(d.phone).toBeNull();
    expect(d.position).not.toBeNull();
  });

  it("gives nothing for a namesake at another address, and no phone from a bare address", () => {
    expect(matchSite(site({ name: "QUEST DIAGNOSTICS PARK RIDGE", address: "1600 DEMPSTER ST", zip: "60068" }), [
      place({ title: "Quest Diagnostics", houseNumber: "1700", postalCode: "60068", phone: "+1" }),
    ])).toEqual({ phone: null, hours: [], position: null });
    expect(matchSite(site({ name: "MED-STOP BUSSE", address: "1424 BUSSE RD.", zip: "60007" }), [
      place({ title: "1424 Busse Rd, Elk Grove Village", resultType: "houseNumber", houseNumber: "1424", postalCode: "60007", phone: "+1" }),
    ]).phone).toBeNull();
  });
});

describe("withSiteDetails", () => {
  it("adds miles from the search's centre, geocoding the address when HERE lists no place there, and asks HERE once a site", async () => {
    here.geocoded = { lat: 41.8858, lng: -87.7181 };
    const s = site({ id: "S9", name: "KORVIC INC", address: "19150 S KEDZIE AVE", zip: "60429" });
    const [one] = await withSiteDetails(env, [s], { lat: 41.8858, lng: -87.6181 });
    expect(one).toMatchObject({ phone: null, hours: [], miles: 5.1 });
    await withSiteDetails(env, [s], { lat: 41.8858, lng: -87.6181 });
    expect(here.calls).toBe(1);
  });

  it("returns Med-Stop's list untouched without a centre or a HERE key", async () => {
    const list = [site({})];
    expect(await withSiteDetails(env, list, null)).toBe(list);
    expect(await withSiteDetails({} as typeof env, list, { lat: 1, lng: 1 })).toBe(list);
  });
});
