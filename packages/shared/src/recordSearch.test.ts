import { describe, expect, it } from "vitest";
import { matchesRecordSearch } from "./recordSearch.js";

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
