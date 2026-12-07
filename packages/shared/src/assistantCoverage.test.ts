import { describe, expect, it } from "vitest";
import {
  ASSISTANT_COVERAGE_GAPS,
  ASSISTANT_NO_RECORDS,
  assistantAnsweredPages,
  assistantCoveragePages,
} from "./assistantCoverage.js";
import { ASSISTANT_DATASET_NAMES, assistantDatasetsFor } from "./assistantDatasets.js";
import { MODULE_KEYS } from "./entitlements.js";
import { SURFACES } from "./surfaceCatalogue.js";

/**
 * D-AIN14 (owner 2026-12-07: "admin should be able to ask any question"). The ledger's header promises
 * every sidebar page is answered, a gap, or holds no records — exactly one — and a gap closes by being
 * answered, never by being forgotten.
 */
describe("Ask 360 coverage ledger", () => {
  const pages = assistantCoveragePages();
  const answered = new Set(assistantAnsweredPages());

  it("every page is answered, a gap, or holds no records", () => {
    const unplaced = pages.filter((k) => !answered.has(k) && !(k in ASSISTANT_COVERAGE_GAPS) && !(k in ASSISTANT_NO_RECORDS));
    expect(unplaced).toEqual([]);
  });

  it("a page that is answered is not also a gap (delete the gap's line when its dataset ships)", () => {
    expect(Object.keys(ASSISTANT_COVERAGE_GAPS).filter((k) => answered.has(k))).toEqual([]);
    expect(Object.keys(ASSISTANT_NO_RECORDS).filter((k) => answered.has(k) || k in ASSISTANT_COVERAGE_GAPS)).toEqual([]);
  });

  it("names only pages that exist", () => {
    const keys = new Set(SURFACES.map((s) => s.key));
    for (const k of [...Object.keys(ASSISTANT_COVERAGE_GAPS), ...Object.keys(ASSISTANT_NO_RECORDS)]) expect(keys.has(k)).toBe(true);
  });

  it("answers Vehicles since the trucks dataset (2026-12-07: 'what is fuel level for 848')", () => {
    expect(answered.has("fleet.vehicles")).toBe(true);
  });

  it("the admin is offered every dataset there is — 'any question' is coverage, not a grant", () => {
    expect(assistantDatasetsFor("admin", null, new Set(MODULE_KEYS))).toEqual(ASSISTANT_DATASET_NAMES);
  });
});
