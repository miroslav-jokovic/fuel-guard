import { describe, expect, it } from "vitest";
import { DRIVER_TEXT_CONSENT, driverTextHelpReply, driverTextVerbalScript } from "./driverTexts.js";

describe("driver-operations line wording (D-TR19, D-IT10)", () => {
  const script = driverTextVerbalScript("Silvicom Inc", "360.silvicominc.com");

  it("speaks every element a toll-free reviewer looks for in a verbal consent script", () => {
    for (const part of [
      "from Silvicom Inc",
      "safety training links",
      "turn off your engine when parked and idling",
      "Message frequency varies.",
      "Message and data rates may apply.",
      "Reply STOP to end",
      "HELP for help",
      "not a condition of your job",
      "360.silvicominc.com/sms-terms",
      "Do you agree?",
    ]) expect(script).toContain(part);
  });

  it("fits the filing's 500-character field word for word, with room to introduce it", () => {
    expect(script.length).toBeLessThanOrEqual(440);
  });

  it("leaves a blank for the company when the caller has no name to give", () => {
    expect(driverTextVerbalScript("  ", "h")).toContain("from [your company name].");
  });

  it("keeps the stored consent inside the column's 10–600 characters and naming idle-engine reminders", () => {
    expect(DRIVER_TEXT_CONSENT.text.length).toBeLessThanOrEqual(600);
    expect(DRIVER_TEXT_CONSENT.text).toContain("idle-engine reminders");
  });

  it("answers HELP in one SMS segment", () => {
    expect(driverTextHelpReply("360.silvicominc.com").length).toBeLessThanOrEqual(160);
  });
});
