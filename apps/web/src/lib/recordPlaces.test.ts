import { describe, expect, it } from "vitest";
import { createMemoryHistory, createRouter } from "vue-router";
import { LIVE_MAP_TAB, MODULE_KEYS, SURFACES, type ModuleSet, type UserRole } from "@silvicom/shared";
import { DASHBOARD_TABS } from "@/features/dashboard/dashboardTabs";
import { ROUTE_TABLE } from "@/router/table";
import { buildNavGroups } from "./nav";
import { paletteEntries } from "./commandPalette";
import { RECORD_PLACES, placeHref, placesFor, type PlaceCaller } from "./recordPlaces";

/**
 * The pages a found record opens ON (D-SB10). The permission block comes first, for the reason the
 * palette's other tests put it first: every row is a link, and a link its reader cannot open is worse
 * than no row.
 */
const allModules = new Set(MODULE_KEYS) as unknown as ModuleSet;
const noDispatch = new Set(MODULE_KEYS.filter((m) => m !== "dispatch")) as unknown as ModuleSet;
const callerFor = (role: UserRole, modules = allModules, opens: PlaceCaller["opens"] = () => true): PlaceCaller => ({
  entries: paletteEntries(buildNavGroups(role, modules), []),
  opens,
  role,
  sections: null,
});
const truck = { id: "v1", name: "848" };
const placesOf = (caller: PlaceCaller, kind: "truck" | "trailer" | "driver" | "load" = "truck", r = truck) =>
  placesFor(kind, r, caller).map((p) => p.name);

describe("who sees which places", () => {
  it("offers an admin every page truck 848 is on, in the catalogue's order", () => {
    expect(placesOf(callerFor("admin"))).toEqual([
      "On the map",
      "Dispatch board",
      "Loads",
      "Route follow-ups",
      "Maintenance",
      "Follow-ups",
      "Safety follow-ups",
      "Idling",
      "Roadside inspections",
      "Fuel log",
      "Fuel costs",
      "Fuel problems",
      "Fuel alerts",
      "Fuel cards",
    ]);
  });

  it("offers no Dispatch board or Loads to an org without Dispatch — the sidebar has neither", () => {
    const names = placesOf(callerFor("admin", noDispatch));
    expect(names).not.toContain("Dispatch board");
    expect(names).not.toContain("Loads");
  });

  it("offers no live map to a role without the Dashboard's Dispatch tab, nor a shop file without Maintenance", () => {
    // safety_manager holds fuel and safety but neither dispatch nor maintenance.
    expect(placesOf(callerFor("safety_manager"))).toEqual([
      "Safety follow-ups",
      "Idling",
      "Roadside inspections",
      "Fuel log",
      "Fuel costs",
      "Fuel problems",
      "Fuel alerts",
      "Fuel cards",
    ]);
  });

  it("offers a driver's test results only to the roles that may read testing records (§382.401)", () => {
    const driver = { id: "d1", name: "Ana Petrovic" };
    expect(placesOf(callerFor("safety_manager"), "driver", driver)).toContain("Drug & alcohol");
    // A recruiter is not one; a guard that opened the page would still not draw the Results tab.
    const recruiter = callerFor("recruiter");
    const withSafety = { ...recruiter, entries: callerFor("admin").entries };
    expect(placesOf(withSafety, "driver", driver)).not.toContain("Drug & alcohol");
  });

  it("drops a place whose link the router guard would turn away", () => {
    const names = placesOf(callerFor("admin", allModules, (to) => !String(to).startsWith("/fuel-cards")));
    expect(names).not.toContain("Fuel cards");
    expect(names).toContain("Fuel log");
  });
});

describe("how each place links", () => {
  const byName = (kind: "truck" | "trailer" | "driver", r: { id: string; name: string }) =>
    Object.fromEntries(placesFor(kind, r, callerFor("admin")).map((p) => [p.name, p.to]));

  it("builds every truck link with its page's own contract: unit numbers where the page keys on them, ids where it keys on ids", () => {
    expect(byName("truck", truck)).toEqual({
      "On the map": "/?tab=dispatch&truck=848",
      "Dispatch board": "/assignments?truck=848",
      Loads: "/loads?truck=v1&scope=all",
      "Route follow-ups": "/loads/follow-ups?trucks=v1&view=all",
      Maintenance: "/shop/units/tractor/v1",
      "Follow-ups": "/shop/follow-ups?trucks=v1&view=all",
      "Safety follow-ups": "/safety/follow-ups?trucks=v1&view=all",
      Idling: "/idling?tab=trucks&trucks.vehicles=v1",
      "Roadside inspections": "/roadside-inspections?view=all&units=v1",
      "Fuel log": "/fuel-log?unit=848",
      "Fuel costs": "/fuel-spend?trucks=v1",
      "Fuel problems": "/fuel-problems?trucks=v1",
      "Fuel alerts": "/anomalies?vehicle=v1",
      "Fuel cards": "/fuel-cards?unit=848",
    });
  });

  it("opens a trailer's shop file and roadside record, and a driver's loads, scores, test results and training", () => {
    expect(byName("trailer", { id: "t1", name: "T1042" })).toEqual({
      Maintenance: "/shop/units/trailer/t1",
      "Roadside inspections": "/roadside-inspections?view=all&units=t1",
    });
    expect(byName("driver", { id: "d1", name: "Ana Petrovic" })).toEqual({
      Loads: "/loads?driver=d1&scope=all",
      "Driver performance": "/driver-performance?drivers=d1",
      "Drug & alcohol": "/drug-alcohol?tab=results&results.drivers=d1",
      Training: "/training?view=progress&drivers=d1",
    });
  });

  it("encodes a unit number a URL would misread", () => {
    expect(placeHref("/fuel-log", { query: { unit: "T 1&2" } })).toBe("/fuel-log?unit=T+1%262");
  });

  it("reads as its record's place: the record's name, the list page's icon and section", () => {
    const fuelLog = placesFor("truck", truck, callerFor("admin")).find((p) => p.name === "Fuel log")!;
    const entry = callerFor("admin").entries.find((e) => e.key === "fuel.log")!;
    expect(fuelLog).toMatchObject({ under: "848", icon: entry.icon, section: entry.section, key: "place:truck:v1:fuel-log" });
  });

  it("says the live map is on the Dashboard's Dispatch tab, by the tab's own name", () => {
    const map = placesFor("truck", truck, callerFor("admin")).find((p) => p.name === "On the map")!;
    expect(map.section).toBe("Dispatch");
  });
});

describe("the catalogue", () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [...ROUTE_TABLE] });

  it("names only real surfaces, and every place resolves to a real route rather than the catch-all", () => {
    for (const place of RECORD_PLACES) {
      const surface = SURFACES.find((s) => s.key === place.surfaceKey);
      expect(surface, place.surfaceKey).toBeDefined();
      const href = placeHref(surface!.path, place.link({ id: "abc", name: "848" }));
      expect(router.resolve(href).name, href).not.toBe("not-found");
    }
  });

  it("names the live map's tab by a key the tab catalogue has, the one every map link writes", () => {
    expect(DASHBOARD_TABS.map((t) => t.key)).toContain(LIVE_MAP_TAB);
  });

  it("gives every place a key that is unique within its kind", () => {
    const keys = RECORD_PLACES.map((p) => `${p.kind}:${p.key}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
