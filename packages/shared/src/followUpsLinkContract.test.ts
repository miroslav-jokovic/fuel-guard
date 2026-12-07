import { describe, expect, it } from "vitest";
import { followUpsToQuery } from "./followUpsLinkContract.js";

describe("followUpsToQuery", () => {
  it("names trucks by vehicle id and opens All open, so a line set aside still shows", () => {
    expect(followUpsToQuery({ vehicleIds: ["v1"], allOpen: true })).toEqual({ trucks: "v1", view: "all" });
  });

  it("says nothing for nothing, so the desk opens on Today", () => {
    expect(followUpsToQuery({})).toEqual({});
  });
});
