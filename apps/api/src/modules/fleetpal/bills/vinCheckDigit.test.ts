import { describe, expect, it } from "vitest";
import { vinCheckDigitHolds } from "./vinCheckDigit.js";

// Textbook VINs, not fleet ones (the repository is public): 1M8GDM9AXKP042788 is 49 CFR 565's own worked
// example; 11111111111111111 checks to 1 by construction.
describe("vinCheckDigitHolds", () => {
  it("accepts a VIN whose ninth character is its check digit, including X for ten", () => {
    expect(vinCheckDigitHolds("1M8GDM9AXKP042788")).toBe(true);
    expect(vinCheckDigitHolds("11111111111111111")).toBe(true);
  });

  it("refuses a VIN with one character misread", () => {
    expect(vinCheckDigitHolds("1M8GDM9AXKP042789")).toBe(false);
    expect(vinCheckDigitHolds("1M8GDM8AXKP042788")).toBe(false);
  });

  it("refuses the wrong length and the letters a VIN never holds", () => {
    expect(vinCheckDigitHolds("1M8GDM9AXKP04278")).toBe(false);
    expect(vinCheckDigitHolds("1M8GDM9AXKP0427880")).toBe(false);
    expect(vinCheckDigitHolds("1M8GDM9AXKP04278O")).toBe(false);
    expect(vinCheckDigitHolds("1m8gdm9axkp042788")).toBe(false);
  });
});
