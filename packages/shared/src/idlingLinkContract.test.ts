import { describe, expect, it } from "vitest";
import { IDLING_QUERY_KEYS, idlingToQuery } from "./idlingLinkContract.js";

describe("idlingToQuery", () => {
  it("writes a window as two calendar days, and the tab its rows are on", () => {
    expect(idlingToQuery({ from: "2026-10-01T05:00:00Z", to: "2026-10-31" }, "drivers")).toEqual({ from: "2026-10-01", to: "2026-10-31", tab: "drivers" });
  });

  it("leaves the window out when none is given, so the page opens its own last 30 days", () => {
    expect(idlingToQuery({})).toEqual({});
  });

  it("opens the Trucks tab narrowed to the trucks named, by vehicle id under the tab's own scope", () => {
    expect(idlingToQuery({ vehicleIds: ["v1", "v2"] }, "drivers")).toEqual({ tab: "trucks", "trucks.vehicles": "v1,v2" });
    expect(IDLING_QUERY_KEYS.truckIds).toBe("trucks.vehicles");
  });
});
