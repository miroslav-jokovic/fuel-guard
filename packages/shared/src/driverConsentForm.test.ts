import { describe, expect, it } from "vitest";
import {
  DRIVER_CONSENT_LINK_TOKEN,
  driverConsentFormWords,
  driverConsentGrantWords,
  driverConsentLinkPath,
  signDriverConsentSchema,
} from "./driverConsentForm.js";

/**
 * The signed consent form's words and request (ORC-CN1, D-ORC80/81). The words are what is stored, so they name the
 * carrier and the number, carry what the carriers require (frequency, rates, STOP, HELP), and keep texts and calls apart.
 */
describe("the consent form's words", () => {
  const w = driverConsentFormWords("Silvicom Inc", "+17085550100");

  it("name the carrier and only the last four digits of the number", () => {
    expect(w.texts).toContain("Silvicom Inc");
    expect(w.texts).toContain("ending 0100");
    expect(w.texts).not.toContain("7085550100");
  });

  it("carry the carriers' required disclosures on the texts box, and say the voice is a computer's on the calls box", () => {
    for (const s of ["Message frequency varies", "Message and data rates may apply", "Reply STOP to end", "HELP"]) expect(w.texts).toContain(s);
    expect(w.calls).toContain("automated assistant (a computer voice)");
    expect(w.calls).toContain("stop calling");
    expect(w.calls).not.toContain("Reply STOP");
  });

  it("say consent is not a condition of the job, on both grants' stored words", () => {
    expect(w.terms).toContain("not a condition of my job");
    expect(driverConsentGrantWords(w.calls, w.terms)).toContain("not a condition of my job");
  });

  it("never name an empty carrier", () => {
    expect(driverConsentFormWords("  ", "+17085550100").texts).toContain("for my carrier");
  });
});

describe("signing", () => {
  it("needs at least one box and a typed name, and keeps the two answers apart", () => {
    expect(signDriverConsentSchema.safeParse({ texts: false, calls: false, signedName: "Dana Driver" }).success).toBe(false);
    expect(signDriverConsentSchema.safeParse({ texts: true, calls: false, signedName: " " }).success).toBe(false);
    expect(signDriverConsentSchema.parse({ texts: false, calls: true, signedName: "  Dana Driver " })).toEqual({ texts: false, calls: true, signedName: "Dana Driver" });
  });

  it("a link's path carries a token of exactly the minted shape", () => {
    expect(driverConsentLinkPath("Abcdefghijklmnopqrstuv_-")).toBe("/consent/Abcdefghijklmnopqrstuv_-");
    expect(DRIVER_CONSENT_LINK_TOKEN.test("Abcdefghijklmnopqrstuv_-")).toBe(true);
    expect(DRIVER_CONSENT_LINK_TOKEN.test("short")).toBe(false);
  });
});
