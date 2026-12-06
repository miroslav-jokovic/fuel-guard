import { describe, expect, it } from "vitest";
import { isOptOutIntent, isStopMessage } from "./smsConsentContract.js";

/**
 * Opt-out intent in a reply with no STOP keyword (audit B4; D-ORC73, FCC 26-67 "any reasonable means"). Unclear
 * refusals of contact read as an opt-out; an ordinary reply about the work does not.
 */
describe("isOptOutIntent", () => {
  it("reads the ways people say stop without the keyword", () => {
    for (const m of ["Don't text me", "dont text me anymore", "Do not message me again", "no more messages please", "No more texts",
      "Take me off your list", "remove me from this", "leave me alone", "I don't want these calls", "not interested in your texts",
      "never contact me again"]) {
      expect(isOptOutIntent(m), m).toBe(true);
    }
  });

  it("does not read an ordinary reply as one", () => {
    for (const m of ["ok shutting it down", "I'm parked, engine off", "Don't worry, it's the reefer", "yes", "call me when you can",
      "message received", "no idle, I'm loading"]) {
      expect(isOptOutIntent(m), m).toBe(false);
    }
  });

  it("the keyword cases stay STOP's (so each fact names its method)", () => {
    expect(isStopMessage("please stop texting me")).toBe(true);
  });
});
