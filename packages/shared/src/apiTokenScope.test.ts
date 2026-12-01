import { describe, expect, it } from "vitest";
import { APP_SECTIONS, callerCanManage, callerCanView, resolveSectionAccess, type SectionClaim } from "./auth.js";
import { isNarrowedToken, tokenScopeOf, withTokenScope } from "./apiTokenScope.js";
import { surfaceGateAllows } from "./surfaces.js";
import type { UserRole } from "./constants.js";

const scoped = (role: UserRole, claim: SectionClaim, ceiling: SectionClaim) =>
  withTokenScope(claim, ceiling, APP_SECTIONS, (s) => resolveSectionAccess(role, s, claim));

describe("an API token's scope on the section claim (D-API17/D-API18)", () => {
  it("a full-access admin token answers exactly as an admin does, and is not narrowed", () => {
    const claim = scoped("admin", {}, {});
    for (const s of APP_SECTIONS) expect(resolveSectionAccess("admin", s, claim)).toBe(resolveSectionAccess("admin", s, null));
    expect(isNarrowedToken(claim)).toBe(false);
  });

  it("an admin token with Billing unticked cannot see Billing, though admin ignores ordinary claims", () => {
    const claim = scoped("admin", {}, { billing: "none" });
    expect(callerCanView("admin", "billing", claim)).toBe(false);
    expect(callerCanManage("admin", "fuel", claim)).toBe(true);
    expect(isNarrowedToken(claim)).toBe(true);
  });

  it("Write unticked leaves Read", () => {
    const claim = scoped("admin", {}, { fuel: "view" });
    expect(callerCanView("admin", "fuel", claim)).toBe(true);
    expect(callerCanManage("admin", "fuel", claim)).toBe(false);
  });

  it("a cap can never raise a role: a dispatcher token 'capped' at manage on Billing still gets the dispatcher's answer", () => {
    const own = resolveSectionAccess("dispatcher", "billing", {});
    const claim = scoped("dispatcher", {}, { billing: "manage" });
    expect(resolveSectionAccess("dispatcher", "billing", claim)).toBe(own);
    expect(isNarrowedToken(claim)).toBe(false);
  });

  it("the org's overrides still apply under the cap, and the cap lowers them", () => {
    const orgGrants: SectionClaim = { safety: "manage" };
    expect(resolveSectionAccess("dispatcher", "safety", scoped("dispatcher", orgGrants, {}))).toBe("manage");
    expect(resolveSectionAccess("dispatcher", "safety", scoped("dispatcher", orgGrants, { safety: "view" }))).toBe("view");
  });

  it("the cap is invisible to iteration and to JSON, so a claim still lists only sections", () => {
    const claim = scoped("dispatcher", { safety: "view" }, { fuel: "none" });
    expect(Object.keys(claim)).toEqual(["safety"]);
    expect(JSON.parse(JSON.stringify(claim))).toEqual({ safety: "view" });
    expect(tokenScopeOf({ ...claim })?.ceiling).toEqual({ fuel: "none" });
  });

  it("an unknown section or value in a stored ceiling is ignored, never honoured", () => {
    const claim = scoped("admin", {}, { bogus: "none", fuel: "everything" } as unknown as SectionClaim);
    expect(tokenScopeOf(claim)?.ceiling).toEqual({});
    expect(isNarrowedToken(claim)).toBe(false);
  });

  it("a person's claim — no token — resolves exactly as before", () => {
    expect(resolveSectionAccess("admin", "billing", { billing: "none" })).toBe("manage");
    expect(isNarrowedToken({ billing: "none" })).toBe(false);
  });

  it("the admin screen gate refuses a narrowed admin token and admits a full one", () => {
    const adminOnly = { gate: { kind: "admin" as const } };
    expect(surfaceGateAllows(adminOnly, "admin", scoped("admin", {}, { billing: "none" }))).toBe(false);
    expect(surfaceGateAllows(adminOnly, "admin", scoped("admin", {}, {}))).toBe(true);
  });
});
