import { describe, expect, it } from "vitest";
import { FOLLOW_UP_DESK_SECTIONS } from "./followUpDesks.js";
import { isEditableSurface, surfaceAllowed, surfaceGateAllows } from "./surfaces.js";
import { SURFACES } from "./surfaceCatalogue.js";

/**
 * Operations › Review decisions is offered to the managers of any section that owns follow-up cases
 * (ORC-R2b, coordinator's ruling 2026-12-03; D-ORC31). The gate is `manageAny(FOLLOW_UP_DESK_SECTIONS)`,
 * answered by `callerCanManage` with the caller's own claim — the same function the API asks, so the
 * sidebar and the per-playbook check cannot disagree about who manages what.
 *
 * What can be wrong:
 *
 *  - THE LIST IS RESTATED. A hand-written `["maintenance", "safety", "dispatch"]` beside the catalogue
 *    would read identically today and drift the day a category moves desk. The gate must hold the
 *    derived list itself.
 *  - THE PAGE IS OFFERED TO SOMEONE WHO CAN REVIEW NOTHING. An accountant or a recruiter manages no
 *    desk's section, so `STAFF` (the gate before this ruling) put a page in their sidebar that could
 *    only ever say "nothing to review".
 *  - THE ORG'S MATRIX IS IGNORED. An org that gives its recruiter maintenance management has made
 *    them a reviewer of maintenance checks; a role list would have kept them out.
 */
const REVIEW = SURFACES.find((s) => s.key === "ops.review")!;

describe("ops.review is shown to whoever manages a desk's section", () => {
  it("gates on the derived desk list itself, and is not a per-role switch", () => {
    expect(REVIEW.gate).toEqual({ kind: "manageAny", sections: FOLLOW_UP_DESK_SECTIONS });
    if (REVIEW.gate.kind !== "manageAny") throw new Error("not a manageAny gate");
    expect(REVIEW.gate.sections).toBe(FOLLOW_UP_DESK_SECTIONS);
    expect(isEditableSurface(REVIEW)).toBe(false);
  });

  it("a fleet manager sees the page", () => {
    expect(surfaceAllowed(REVIEW, "fleet_manager", null, null)).toBe(true);
  });

  it("an accountant and a recruiter do not", () => {
    expect(surfaceAllowed(REVIEW, "accountant", null, null)).toBe(false);
    expect(surfaceAllowed(REVIEW, "recruiter", null, null)).toBe(false);
  });

  it("an org whose matrix gives a recruiter maintenance management does show it to them", () => {
    expect(surfaceAllowed(REVIEW, "recruiter", { maintenance: "manage" }, null)).toBe(true);
  });

  it("an org that lowers a fleet manager to viewing every desk's section hides it from them", () => {
    const viewOnly = { maintenance: "view", safety: "view", dispatch: "view" } as const;
    expect(surfaceGateAllows(REVIEW, "fleet_manager", viewOnly)).toBe(false);
  });
});
