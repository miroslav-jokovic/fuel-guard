import { describe, expect, it } from "vitest";
import {
  externalLoadSchema,
  LOAD_SOURCE_KEY_PATTERN,
  LOAD_SOURCES,
  loadPostingSchema,
  SOURCE_POSTING_ID_MAX,
  type LoadPosting,
} from "./externalLoadContract.js";

// Written by hand: no real load, customer or broker (the repository is public).
const posting = (o: Partial<LoadPosting> = {}): LoadPosting => ({
  source: "own", sourcePostingId: "l-1", ref: "900001", readAt: "2026-12-11T15:00:00.000Z",
  customer: null, brokerRef: null, commodity: null, weightLbs: null, pieces: null, hazmat: null, equipmentRequired: null,
  stops: [{ seq: 1, kind: "pickup", name: null, city: "Peoria", state: "IL", postalCode: null, appointmentStart: null, appointmentEnd: null, lat: null, lng: null }],
  ...o,
});

describe("the load posting contract", () => {
  it("the key's limits are dispatch_postings' checks: source ^[a-z][a-z0-9_]{1,40}$, posting id 1–200 characters", () => {
    expect(LOAD_SOURCE_KEY_PATTERN.source).toBe("^[a-z][a-z0-9_]{1,40}$");
    expect(SOURCE_POSTING_ID_MAX).toBe(200);
  });

  it("every connected source's word is a key the flow record accepts", () => {
    for (const s of LOAD_SOURCES) expect(LOAD_SOURCE_KEY_PATTERN.test(s)).toBe(true);
  });

  it("the source pattern takes 41 characters and refuses 42, a capital and a leading digit", () => {
    expect(LOAD_SOURCE_KEY_PATTERN.test("a" + "b".repeat(40))).toBe(true);
    expect(LOAD_SOURCE_KEY_PATTERN.test("a" + "b".repeat(41))).toBe(false);
    expect(LOAD_SOURCE_KEY_PATTERN.test("Own")).toBe(false);
    expect(LOAD_SOURCE_KEY_PATTERN.test("1own")).toBe(false);
  });

  it("a posting id of 200 characters is accepted, 201 and the empty one are refused", () => {
    expect(loadPostingSchema.safeParse(posting({ sourcePostingId: "x".repeat(SOURCE_POSTING_ID_MAX) })).success).toBe(true);
    expect(loadPostingSchema.safeParse(posting({ sourcePostingId: "x".repeat(SOURCE_POSTING_ID_MAX + 1) })).success).toBe(false);
    expect(loadPostingSchema.safeParse(posting({ sourcePostingId: "" })).success).toBe(false);
  });

  it("refuses a source that is not connected", () => {
    expect(loadPostingSchema.safeParse({ ...posting(), source: "dat" }).success).toBe(false);
  });

  it("an ExternalLoad is one posting or more, never none", () => {
    expect(externalLoadSchema.safeParse({ postings: [posting()] }).success).toBe(true);
    expect(externalLoadSchema.safeParse({ postings: [] }).success).toBe(false);
  });
});
