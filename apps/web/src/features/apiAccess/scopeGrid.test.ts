import { describe, expect, it } from "vitest";
import { TOKEN_SCOPE_SECTIONS, type SectionAccess } from "@silvicom/shared";
import { accessSummary, blockedReason, ceilingOf, gridRows, isNarrowed, levelsOf, setRead, setWrite, startingLevels, type Reach } from "./scopeGrid";

/** INTEGRATION-API-PLAN D-API17/D-API18: the grid is the role's reach, untick-only, Write implies Read. */
const all = (a: SectionAccess): Reach => Object.fromEntries(TOKEN_SCOPE_SECTIONS.map((s) => [s, a]));
const DISPATCHER: Reach = { ...all("none"), dispatch: "manage", fuel: "view" };

describe("the scope grid", () => {
  it("is every section but admin, named by SECTION_LABELS, so a new section appears by itself", () => {
    const rows = gridRows(all("manage"), levelsOf(all("manage"), {}));
    expect(rows.map((r) => r.section)).toEqual([...TOKEN_SCOPE_SECTIONS]);
    expect(rows.map((r) => r.section)).not.toContain("admin");
    expect(rows.every((r) => r.label.length > 0)).toBe(true);
  });

  it("starts at the role's reach and sends an empty ceiling when nothing is unticked — the only unnarrowed shape", () => {
    const lv = levelsOf(DISPATCHER, {});
    expect(lv.dispatch).toBe("manage");
    expect(ceilingOf(DISPATCHER, lv)).toEqual({});
    expect(isNarrowed(DISPATCHER, lv)).toBe(false);
  });

  it("sends only the sections lowered below the role", () => {
    const lv = setWrite(DISPATCHER, levelsOf(DISPATCHER, {}), "dispatch", false);
    expect(ceilingOf(DISPATCHER, lv)).toEqual({ dispatch: "view" });
    expect(isNarrowed(DISPATCHER, lv)).toBe(true);
  });

  it("Write ticks Read; unticking Read takes Write away; unticking Write leaves Read", () => {
    let lv = levelsOf(DISPATCHER, { dispatch: "none" });
    lv = setWrite(DISPATCHER, lv, "dispatch", true);
    expect(lv.dispatch).toBe("manage");
    lv = setWrite(DISPATCHER, lv, "dispatch", false);
    expect(lv.dispatch).toBe("view");
    lv = setWrite(DISPATCHER, lv, "dispatch", true);
    lv = setRead(DISPATCHER, lv, "dispatch", false);
    expect(lv.dispatch).toBe("none");
  });

  it("can never tick a box above the role, and says why it is disabled", () => {
    const lv = levelsOf(DISPATCHER, {});
    expect(setWrite(DISPATCHER, lv, "fuel", true).fuel).toBe("view");
    expect(setRead(DISPATCHER, lv, "billing", true).billing).toBe("none");
    const billing = gridRows(DISPATCHER, lv).find((r) => r.section === "billing")!;
    expect(blockedReason("dispatcher", billing, "write")).toBe("Dispatcher cannot write Billing");
    const dispatch = gridRows(DISPATCHER, lv).find((r) => r.section === "dispatch")!;
    expect(blockedReason("dispatcher", dispatch, "write")).toBeNull();
  });

  it("an outside company starts with Settings unticked (D-API16)", () => {
    expect(startingLevels(all("manage"), true).settings).toBe("none");
    expect(startingLevels(all("manage"), false).settings).toBe("manage");
  });
});

describe("what the Access column says", () => {
  it("names the preset when nothing is unticked, and counts read and write otherwise", () => {
    expect(accessSummary("admin", all("manage"), {})).toBe("Full access");
    expect(accessSummary("auditor", all("view"), {})).toBe("Read-only");
    expect(accessSummary("dispatcher", DISPATCHER, {})).toBe("As Dispatcher");
    expect(accessSummary("dispatcher", DISPATCHER, { dispatch: "view" })).toBe("Custom: 2 read, 0 write");
  });

  it("a ceiling that lowers nothing is not called custom", () => {
    expect(accessSummary("dispatcher", DISPATCHER, { billing: "none" })).toBe("As Dispatcher");
  });

  it("says only what is certain while the role's reach is loading", () => {
    expect(accessSummary("dispatcher", null, {})).toBe("Dispatcher");
    expect(accessSummary("dispatcher", null, { dispatch: "view" })).toBe("Dispatcher, limited");
  });
});
