import { describe, expect, it } from "vitest";
import { isUnknown } from "@silvicom/shared";
import { DISPATCH_READ_LIMITS, dispatchReadBound } from "./dispatchReadBound.js";

const { maxPages, maxBytes } = DISPATCH_READ_LIMITS;

describe("the dispatch lane's read bound (D-DSW122)", () => {
  it("is ten pages and 5 MB", () => {
    expect(DISPATCH_READ_LIMITS).toEqual({ maxPages: 10, maxBytes: 5 * 1024 * 1024 });
  });

  it("pages: the limit is read, one more is not, and the reason names the limit", () => {
    expect(dispatchReadBound({ bytes: 1000, pages: maxPages })).toEqual({ bytes: 1000, pages: maxPages });
    const over = dispatchReadBound({ bytes: 1000, pages: maxPages + 1 });
    expect(isUnknown(over)).toBe(true);
    expect(isUnknown(over) && over.unknownWhy).toMatch(/11 pages.*at most 10.*stays with the dispatcher/);
  });

  it("bytes: the limit is read, one byte more is not, and the reason names the limit", () => {
    expect(isUnknown(dispatchReadBound({ bytes: maxBytes, pages: 3 }))).toBe(false);
    const over = dispatchReadBound({ bytes: maxBytes + 1, pages: 3 });
    expect(isUnknown(over) && over.unknownWhy).toMatch(/at most 5\.0 MB.*stays with the dispatcher/);
  });
});
