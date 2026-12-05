import { describe, expect, it } from "vitest";
import {
  MCLEOD_EMAIL_MAX_LENGTH, cutOffMailDomain, driverEmailProblem, driverEmailProblemText, emailLooksCutOff,
} from "./driverEmail.js";

// Synthetic addresses only (public repo). Each is built to the length the case needs.
const at28 = (domain: string) => `${"a".repeat(MCLEOD_EMAIL_MAX_LENGTH - domain.length - 1)}@${domain}`;

describe("driverEmailProblem (D-ORC115)", () => {
  it("flags a well-known domain with its end cut off, from any source, and names the likely whole one", () => {
    expect(driverEmailProblem("driver@gmail.co", "mcleod")).toEqual({ kind: "cut_domain", domain: "gmail.co", likely: "gmail.com" });
    expect(driverEmailProblem("driver@YAHOO.CO", "manual")).toEqual({ kind: "cut_domain", domain: "yahoo.co", likely: "yahoo.com" });
    expect(driverEmailProblem("driver@hotmail.c", null)?.kind).toBe("cut_domain");
    expect(driverEmailProblem("driver@comcast.n", null)).toMatchObject({ likely: "comcast.net" });
  });

  it("leaves whole domains and unknown ones alone", () => {
    expect(driverEmailProblem("driver@gmail.com", "mcleod")).toBeNull();
    expect(driverEmailProblem("driver@carrier.co", "mcleod")).toBeNull();
    expect(cutOffMailDomain("gmail.com")).toBeNull();
    expect(cutOffMailDomain("gm")).toBeNull();
  });

  it("flags a McLeod value that fills the 28-character column, but not one the office typed", () => {
    const v = at28("example.org");
    expect(v).toHaveLength(MCLEOD_EMAIL_MAX_LENGTH);
    expect(driverEmailProblem(v, "mcleod")).toEqual({ kind: "at_mcleod_limit" });
    expect(driverEmailProblem(v, null)).toEqual({ kind: "at_mcleod_limit" });
    expect(driverEmailProblem(v, "manual")).toBeNull();
    expect(driverEmailProblem(v.slice(1), "mcleod")).toBeNull();
  });

  it("a value at the limit that still ends in a whole well-known domain was not cut", () => {
    const v = at28("gmail.com");
    expect(v).toHaveLength(MCLEOD_EMAIL_MAX_LENGTH);
    expect(driverEmailProblem(v, "mcleod")).toBeNull();
    // A company domain cut from .com to .co is still caught by the length (production, 2026-12-05).
    expect(driverEmailProblem(at28("carrier-trucking.co"), "mcleod")).toEqual({ kind: "at_mcleod_limit" });
  });

  it("a cut domain beats the length, so the office is told the likely fix", () => {
    expect(driverEmailProblem(at28("gmail.co"), "mcleod")?.kind).toBe("cut_domain");
  });

  it("missing is a problem for the list, but not a cut-off address", () => {
    expect(driverEmailProblem("  ", "mcleod")).toEqual({ kind: "missing" });
    expect(emailLooksCutOff(null, null)).toBe(false);
    expect(emailLooksCutOff("driver@gmail.co", "manual")).toBe(true);
    expect(emailLooksCutOff("driver@gmail.com", "mcleod")).toBe(false);
  });

  it("says each problem in one sentence the office can act on", () => {
    expect(driverEmailProblemText({ kind: "cut_domain", domain: "gmail.co", likely: "gmail.com" })).toContain('probably "gmail.com"');
    expect(driverEmailProblemText({ kind: "at_mcleod_limit" })).toContain("28 characters");
  });
});
