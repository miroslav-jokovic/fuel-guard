import { describe, expect, it } from "vitest";
import { matchesRecordSearch, matchesRecordSearchClosely, searchRecords } from "./recordSearch.js";

const line = {
  names: ["Harsh braking", "MIKE JOHNSON", "Aleksandar Petrović"],
  units: ["1201", "53RF803"],
  phones: ["(312) 555-0100"],
};

describe("matchesRecordSearch", () => {
  it("matches everything for an empty term", () => {
    expect(matchesRecordSearch("  ", line)).toBe(true);
  });
  it("finds a record by several words spread over its fields", () => {
    expect(matchesRecordSearch("mike 1201", line)).toBe(true);
    expect(matchesRecordSearch("harsh 1201", line)).toBe(true);
    expect(matchesRecordSearch("mike 1202", line)).toBe(false);
  });
  it("matches a unit as a whole token or its start, never inside a longer number", () => {
    expect(matchesRecordSearch("120", line)).toBe(true);
    expect(matchesRecordSearch("201", line)).toBe(false);
    expect(matchesRecordSearch("truck 1201", line)).toBe(true);
  });
  it("matches a phone by its digits however it is typed", () => {
    expect(matchesRecordSearch("312-555-0100", line)).toBe(true);
    expect(matchesRecordSearch("5550100", line)).toBe(true);
  });
  it("ignores case and accents", () => {
    expect(matchesRecordSearch("PETROVIC", line)).toBe(true);
  });
  it("still matches a multi-word name as typed", () => {
    expect(matchesRecordSearch("harsh brak", line)).toBe(true);
    expect(matchesRecordSearch("johnson mike", line)).toBe(true);
  });
});

describe("matchesRecordSearch with a unit prefix among several words", () => {
  it("keeps 'truck' with the number after it", () => {
    expect(matchesRecordSearch("mike truck 1201", line)).toBe(true);
    expect(matchesRecordSearch("mike truck 0100", line)).toBe(false);
  });
});

describe("matchesRecordSearch on identifiers", () => {
  const load = { ids: ["0291013", "1UYVS2538L2756034"], units: ["1676"] };
  it("ignores a McLeod number's leading zeros", () => {
    expect(matchesRecordSearch("291013", load)).toBe(true);
    expect(matchesRecordSearch("0291013", load)).toBe(true);
  });
  it("finds a long id by its last five or more characters, but never a unit by its tail", () => {
    expect(matchesRecordSearch("2756034", load)).toBe(true);
    expect(matchesRecordSearch("6034", load)).toBe(false);
    expect(matchesRecordSearch("676", load)).toBe(false);
  });
});

// Vehicles/Trailers search audit, 2026-12-06 — every case below failed on the production fleet.
// Made-up units, plates and VINs (the repo is public); the shapes are the fleet's.
const truck = { names: ["International", "LT625", "2027", "Pat Driver"], units: ["689"], ids: ["P1005705", "3AKJHHDR1SSVP9440"] };
const reefer = { names: ["Stoughton", "Reefer"], units: ["R535965", "806"], ids: ["806453ST", "1DW1A5321SS123456"] };

describe("matchesRecordSearch on the fleet's identifiers", () => {
  it("finds a VIN pasted with spaces or dashes", () => {
    expect(matchesRecordSearch("3akj hhdr 1ssv p944 0", truck)).toBe(true);
    expect(matchesRecordSearch("3AKJ-HHDR-1SSV-P9440", truck)).toBe(true);
    expect(matchesRecordSearch("3akj hhdr 9999", truck)).toBe(false);
  });
  it("finds a reefer trailer by its number without McLeod's R", () => {
    expect(matchesRecordSearch("535965", reefer)).toBe(true);
    expect(matchesRecordSearch("5359", reefer)).toBe(true);
    expect(matchesRecordSearch("R535965", reefer)).toBe(true);
  });
  it("does not read a three-digit truck number as the start of a plate", () => {
    const other = { names: ["Wabash"], units: ["531800"], ids: ["806453ST"] };
    expect(matchesRecordSearch("806", other)).toBe(false);
    expect(matchesRecordSearch("8064", other)).toBe(true);
    expect(matchesRecordSearch("806", reefer)).toBe(true);
  });
  it("never reads a number from inside a word such as a model or a year", () => {
    expect(matchesRecordSearch("625", truck)).toBe(false);
    expect(matchesRecordSearch("6", truck)).toBe(true);
    expect(matchesRecordSearch("7", truck)).toBe(false);
    expect(matchesRecordSearch("2027", truck)).toBe(true);
    expect(matchesRecordSearch("lt625", truck)).toBe(true);
    expect(matchesRecordSearch("lt 625", truck)).toBe(true);
    expect(matchesRecordSearch("lt-625", truck)).toBe(true);
  });
  it("reads the office's shorthand for a make as the make", () => {
    expect(matchesRecordSearch("intl", truck)).toBe(true);
    expect(matchesRecordSearch("intl 689", truck)).toBe(true);
    expect(matchesRecordSearch("kw", truck)).toBe(false);
  });
});

describe("matchesRecordSearchClosely", () => {
  it("forgives one slip in a word of five letters or more, two from nine", () => {
    expect(matchesRecordSearchClosely("internatonal", truck)).toBe(true);
    expect(matchesRecordSearchClosely("interantional", truck)).toBe(true);
    expect(matchesRecordSearchClosely("stoughten reefer", reefer)).toBe(true);
    expect(matchesRecordSearchClosely("intrnationl", truck)).toBe(true);
    expect(matchesRecordSearchClosely("xnternatxonxl", truck)).toBe(false);
  });
  it("never forgives a slip in a number, a unit, an id or a short word", () => {
    expect(matchesRecordSearchClosely("688", truck)).toBe(false);
    expect(matchesRecordSearchClosely("3AKJHHDR1SSVP9441", truck)).toBe(false);
    expect(matchesRecordSearchClosely("pst", truck)).toBe(false);
  });
});

describe("searchRecords", () => {
  const rows = [
    { u: "5370240", ids: [] as string[] },
    { u: "5370241", ids: [] as string[] },
    { u: "537024", ids: [] as string[] },
    { u: "540001", ids: [] as string[] },
  ];
  const fieldsOf = (r: { u: string }) => ({ names: ["Wabash"], units: [r.u] });
  it("puts the row the term names exactly first and keeps the given order otherwise", () => {
    expect(searchRecords(rows, "537024", fieldsOf).rows.map((r) => r.u)).toEqual(["537024", "5370240", "5370241"]);
  });
  it("returns every row for an empty term", () => {
    expect(searchRecords(rows, " ", fieldsOf)).toEqual({ rows, close: false });
  });
  it("falls back to close matches only when nothing matched as typed, and says so", () => {
    expect(searchRecords(rows, "wabsh", fieldsOf)).toEqual({ rows, close: true });
    expect(searchRecords(rows, "wabash", fieldsOf).close).toBe(false);
    expect(searchRecords(rows, "zzzzzz", fieldsOf)).toEqual({ rows: [], close: false });
  });
});
