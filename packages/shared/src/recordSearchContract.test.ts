import { describe, expect, it } from "vitest";
import { recordMatchRank, recordSearchPattern, recordSearchTerm, splitKindWord } from "./recordSearchContract.js";

/** The ⌘K record term (D-SB8): what survives into an `ilike` pattern and a PostgREST `.or()` string. */
describe("recordSearchTerm", () => {
  it("keeps what unit numbers, load numbers and names are made of", () => {
    expect(recordSearchTerm("T-1042")).toBe("T-1042");
    expect(recordSearchTerm("L123.4")).toBe("L123.4");
    expect(recordSearchTerm("O'Neil")).toBe("O'Neil");
    expect(recordSearchTerm("#77")).toBe("#77");
    expect(recordSearchTerm("Đorđe")).toBe("Đorđe");
  });

  it("turns LIKE wildcards and .or() syntax into spaces", () => {
    expect(recordSearchTerm('10%_4,2)(x"\\')).toBe("10 4 2 x");
    expect(recordSearchTerm("a*b:c")).toBe("a b c");
  });

  it("answers null when too little is left to name one record", () => {
    expect(recordSearchTerm("")).toBeNull();
    expect(recordSearchTerm(" 7 ")).toBeNull();
    expect(recordSearchTerm("%%,,")).toBeNull();
  });

  it("caps the length, so a pasted paragraph is not a query", () => {
    expect(recordSearchTerm("x".repeat(500))).toHaveLength(40);
  });

  it("wraps the term for a contains match", () => {
    expect(recordSearchPattern("1042")).toBe("%1042%");
  });
});

/** D-SB10: the exact unit first, whatever order the database returned the rows in. */
describe("recordMatchRank", () => {
  it("ranks the exact name above one that merely contains it", () => {
    expect(recordMatchRank("848", "848")).toBe(0);
    expect(recordMatchRank("8480", "848")).toBe(1);
    expect(recordMatchRank("1848", "848")).toBe(3);
  });

  it("ignores case, so a trailer typed in lower case is still exact", () => {
    expect(recordMatchRank("T-1042", "t-1042")).toBe(0);
  });

  it("finds a name by the start of any of its words", () => {
    expect(recordMatchRank("Ana Petrovic", "petro")).toBe(2);
    expect(recordMatchRank("Ana Petrovic", "ana pet")).toBe(1);
    expect(recordMatchRank("Ana Petrovic", "pet ana")).toBe(2);
    expect(recordMatchRank("Ana Petrovic", "trov")).toBe(3);
  });
});

describe("splitKindWord", () => {
  const kinds = [
    { kind: "truck", noun: "truck" },
    { kind: "driver", noun: "driver" },
    { kind: "load", noun: "load" },
  ] as const;

  it("reads a kind word before or after the name as which kind to search", () => {
    expect(splitKindWord("848 truck", kinds)).toEqual({ kind: "truck", term: "848" });
    expect(splitKindWord("Truck 848", kinds)).toEqual({ kind: "truck", term: "848" });
    expect(splitKindWord("driver ana petrovic", kinds)).toEqual({ kind: "driver", term: "ana petrovic" });
    expect(splitKindWord("loads 5512", kinds)).toEqual({ kind: "load", term: "5512" });
  });

  it("keeps the whole input when the kind word leaves too little, or is part of a name", () => {
    expect(splitKindWord("truck", kinds)).toEqual({ kind: null, term: "truck" });
    expect(splitKindWord("truck 7", kinds)).toEqual({ kind: null, term: "truck 7" });
    expect(splitKindWord("Ana Truckee", kinds)).toEqual({ kind: null, term: "Ana Truckee" });
  });
});
