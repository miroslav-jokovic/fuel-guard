import { describe, expect, it } from "vitest";
import { partsLinkScreens, type PartsLinkFacts } from "@/features/apply/partsLink";

const facts = (over: Partial<PartsLinkFacts> = {}): PartsLinkFacts => ({
  requestedParts: null,
  applicationSentAt: null,
  partOneNeeded: true,
  ceremonyNeeded: true,
  expectationsNeeded: true,
  photosFinished: false,
  ...over,
});

describe("a full link is untouched (every link before 0671)", () => {
  it("passes the page's own facts straight through, for NULL and for an API that sends nothing", () => {
    for (const requestedParts of [null, undefined]) {
      expect(partsLinkScreens(facts({ requestedParts }))).toEqual({
        partial: false, expectationsNeeded: true, partOneNeeded: true, ceremonyNeeded: true, photosNeeded: false, partsDone: false,
      });
    }
  });

  it("a parts link whose form the office has since sent is the application's again", () => {
    expect(partsLinkScreens(facts({ requestedParts: ["documents"], applicationSentAt: "2026-12-01T00:00:00Z" })).partial).toBe(false);
  });
});

describe("a link sent for chosen parts (AS-3, D-AS9)", () => {
  it("a photos-only link shows only the photos, then everything-done once the applicant says so", () => {
    const open = partsLinkScreens(facts({ requestedParts: ["documents"] }));
    expect(open).toMatchObject({ partial: true, expectationsNeeded: false, partOneNeeded: false, ceremonyNeeded: false, photosNeeded: true, partsDone: false });
    expect(partsLinkScreens(facts({ requestedParts: ["documents"], photosFinished: true }))).toMatchObject({ photosNeeded: false, partsDone: true });
  });

  it("walks Part 1, then the permissions, then the photos, in that order", () => {
    const sent = ["documents", "part1", "permissions"];
    expect(partsLinkScreens(facts({ requestedParts: sent }))).toMatchObject({ partOneNeeded: true, photosNeeded: false });
    expect(partsLinkScreens(facts({ requestedParts: sent, partOneNeeded: false }))).toMatchObject({ ceremonyNeeded: true, photosNeeded: false });
    expect(partsLinkScreens(facts({ requestedParts: sent, partOneNeeded: false, ceremonyNeeded: false }))).toMatchObject({ photosNeeded: true });
  });

  it("skips what was done in the office (D-AS7) — the page's facts already read it done", () => {
    const s = partsLinkScreens(facts({ requestedParts: ["permissions"], partOneNeeded: false, ceremonyNeeded: false }));
    expect(s).toMatchObject({ ceremonyNeeded: false, partsDone: true });
  });

  it("never opens a part that was not sent, however unfinished it is", () => {
    const s = partsLinkScreens(facts({ requestedParts: ["documents"], partOneNeeded: true, ceremonyNeeded: true }));
    expect(s).toMatchObject({ partOneNeeded: false, ceremonyNeeded: false, photosNeeded: true });
  });
});

describe("a link whose application the office holds on paper (AS-5, D-AS6)", () => {
  it("a full link asks Part 1 and the permissions, then says everything is done instead of waiting for a form", () => {
    expect(partsLinkScreens(facts({ paperApplicationOnFile: true }))).toMatchObject({
      partial: true, expectationsNeeded: false, partOneNeeded: true, partsDone: false,
    });
    expect(partsLinkScreens(facts({ paperApplicationOnFile: true, partOneNeeded: false, ceremonyNeeded: false })))
      .toMatchObject({ partial: true, photosNeeded: false, partsDone: true });
  });

  it("a parts link keeps exactly the parts it was sent for", () => {
    expect(partsLinkScreens(facts({ paperApplicationOnFile: true, requestedParts: ["documents"] })))
      .toMatchObject({ partOneNeeded: false, ceremonyNeeded: false, photosNeeded: true });
  });

  it("a form the office sent anyway is the application's link again", () => {
    expect(partsLinkScreens(facts({ paperApplicationOnFile: true, applicationSentAt: "2026-12-01T00:00:00Z" })).partial).toBe(false);
  });
});
