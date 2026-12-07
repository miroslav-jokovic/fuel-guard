import { describe, expect, it } from "vitest";
import { driverPerformanceToQuery } from "./driverPerformanceLinkContract.js";
import { DRUG_ALCOHOL_QUERY_KEYS, drugAlcoholResultsToQuery } from "./drugAlcoholLinkContract.js";
import { roadsideInspectionsToQuery } from "./roadsideInspectionsLinkContract.js";
import { trainingProgressToQuery } from "./trainingLinkContract.js";

/** The exact record filters ⌘K's places open with (SIDEBAR-REDESIGN-PLAN Q-SB5): ids, never text. */
describe("record filter link contracts", () => {
  it("opens a unit's whole roadside record, by our truck or trailer ids", () => {
    expect(roadsideInspectionsToQuery({ unitIds: ["v1", "t1"] })).toEqual({ view: "all", units: "v1,t1" });
    expect(roadsideInspectionsToQuery({})).toEqual({});
  });

  it("narrows Driver performance by driver id and leaves the week to the page", () => {
    expect(driverPerformanceToQuery({ driverIds: ["d1"] })).toEqual({ drivers: "d1" });
  });

  it("opens Drug & alcohol on the Results tab, the driver key under the tab's scope", () => {
    expect(drugAlcoholResultsToQuery({ driverIds: ["d1"] })).toEqual({ tab: "results", "results.drivers": "d1" });
    expect(DRUG_ALCOHOL_QUERY_KEYS.resultsDrivers).toBe("results.drivers");
  });

  it("opens Training on Progress, narrowed by driver id", () => {
    expect(trainingProgressToQuery({ driverIds: ["d1", "d2"] })).toEqual({ view: "progress", drivers: "d1,d2" });
  });
});
