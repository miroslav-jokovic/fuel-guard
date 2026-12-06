import { describe, expect, it } from "vitest";
import type { Driver } from "@silvicom/shared";
import { consentFilterCounts, filterRoster, homeTimeFilterCounts, sortRoster, type RosterRowFilters } from "./rosterRows";

const driver = (id: string, over: Partial<Driver> = {}): Driver =>
  ({ id, full_name: id.toUpperCase(), status: "active", archived_at: null, phone: null, employee_id: null, samsara_username: null, current_hos_vehicle: null, ...over }) as Driver;

const base: RosterRowFilters = { term: "", status: "", showArchived: false, seat: "", seated: new Set(), units: new Map(), file: "", due: "", req: "", home: "", homeStates: new Map(), email: "", consent: "", consentOf: new Map() };
const names = (ds: Driver[]) => ds.map((d) => d.id);

describe("the Drivers list's search (HOME-TIME-VISIBILITY-PLAN D-HT22)", () => {
  // Production's case, 2026-11-23: the unit number sat inside another driver's phone number.
  const leonard = driver("leonard", { phone: "(312) 555-0134" });
  const jane = driver("jane", { phone: "(773) 676-2210" });
  const units = new Map([["leonard", ["676"]], ["jane", ["412"]]]);

  it("finds the driver in the truck, and not the one whose phone holds the digits", () => {
    expect(names(filterRoster([leonard, jane], new Map(), { ...base, units, term: "676" }))).toEqual(["leonard"]);
  });

  it("finds the truck Samsara has him signed in to, when the roster seats him elsewhere", () => {
    const signedIn = driver("sam", { current_hos_vehicle: "901" });
    expect(names(filterRoster([signedIn, jane], new Map(), { ...base, units, term: "901" }))).toEqual(["sam"]);
  });

  it("still finds by name, Samsara username and a phone typed as digits", () => {
    const d = driver("x", { full_name: "LEONARD BURRELL", samsara_username: "lburrell", phone: "(312) 555-0134" });
    for (const term of ["burrell", "lburr", "555-0134"]) expect(names(filterRoster([d], new Map(), { ...base, term }))).toEqual(["x"]);
  });
});

describe("the Drivers list's Home time filter (HOME-TIME-VISIBILITY-PLAN D-HT23)", () => {
  const ds = ["home", "late", "soon", "working", "fired"].map((id) => driver(id, id === "fired" ? { status: "terminated" } : {}));
  const homeStates = new Map([["home", "active"], ["late", "overdue"], ["soon", "scheduled"], ["fired", "active"]] as const);
  const f: RosterRowFilters = { ...base, status: "active", homeStates };
  const pick = (home: string) => names(filterRoster(ds, new Map(), { ...f, home }));

  it("narrows to who is home now, overdue, scheduled, or not home now", () => {
    expect(pick("on")).toEqual(["home", "late"]);
    expect(pick("overdue")).toEqual(["late"]);
    expect(pick("scheduled")).toEqual(["soon"]);
    expect(pick("off")).toEqual(["soon", "working"]);
    expect(pick("")).toEqual(["home", "late", "soon", "working"]);
  });

  it("counts each word with every other control as set, so the number is the rows it leaves", () => {
    // The terminated driver is home, but the Status control leaves him out, so no count includes him.
    expect(homeTimeFilterCounts(ds, new Map(), { ...f, home: "overdue" })).toEqual({ on: 2, overdue: 1, scheduled: 1, off: 2 });
  });
});

describe("the Drivers list's Email filter (D-ORC116)", () => {
  // Synthetic addresses (public repo); the 28-character one is built to McLeod's column width.
  const at28 = `${"a".repeat(28 - "@example.org".length)}@example.org`;
  const ds = [
    driver("none", { email: null }),
    driver("cut", { email: "driver@gmail.co", email_source: "mcleod" }),
    driver("full_mcleod", { email: at28, email_source: "mcleod" }),
    driver("full_typed", { email: at28, email_source: "manual" }),
    driver("fine", { email: "driver@gmail.com", email_source: "mcleod" }),
  ];

  it("keeps the drivers whose email is missing or looks cut off, by the shared rule", () => {
    expect(names(filterRoster(ds, new Map(), { ...base, email: "fix" }))).toEqual(["none", "cut", "full_mcleod"]);
  });

  it("an unknown word is no filter, as ?home= and ?file= are", () => {
    expect(names(filterRoster(ds, new Map(), { ...base, email: "banana" }))).toHaveLength(5);
  });
});

describe("the Drivers list's Consent filter and sort (ORC-CN4)", () => {
  const ds = ["agreed", "opened", "sent", "never", "no", "fired"].map((id) => driver(id, id === "fired" ? { status: "terminated" } : {}));
  const consentOf = new Map([["agreed", "agreed"], ["opened", "opened"], ["sent", "sent"], ["never", "not_sent"], ["no", "declined"], ["fired", "opened"]] as const);
  const f: RosterRowFilters = { ...base, status: "active", consentOf };

  it("Not finished leaves the drivers to call, and each count is the rows its word would leave, the other filters as set", () => {
    expect(names(filterRoster(ds, new Map(), { ...f, consent: "unfinished" }))).toEqual(["opened", "sent", "never"]);
    expect(consentFilterCounts(ds, new Map(), f)).toMatchObject({ finished: 1, unfinished: 3, opened: 1, sent: 1, not_sent: 1, declined: 1 });
  });

  it("sorts least done first and agreed last, either way round", () => {
    const asc = sortRoster(filterRoster(ds, new Map(), f), { key: "consent", dir: "asc" }, new Map(), consentOf);
    expect(names(asc)).toEqual(["never", "sent", "opened", "no", "agreed"]);
    const desc = sortRoster(filterRoster(ds, new Map(), f), { key: "consent", dir: "desc" }, new Map(), consentOf);
    expect(names(desc)[0]).toBe("agreed");
  });
});
