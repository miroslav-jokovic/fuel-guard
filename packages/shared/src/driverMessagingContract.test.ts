import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, modeCeilingForRisk } from "./capabilities/index.js";
import {
  messageDriverAction,
  nextDriverChannel,
  textDriverAction,
  type DriverChannelFacts,
} from "./driverMessagingContract.js";

const base: DriverChannelFacts = {
  hasLiveApp: true,
  appMessage: null,
  smsFallbackAllowed: true,
  numberState: "agreed",
  inTextingHours: true,
};

describe("driver messaging actions (D-ORC18 amended)", () => {
  it("both actions are in the registry under the messaging module, and nothing is a Samsara send", () => {
    expect(ACTION_REGISTRY["messaging.message_driver"]).toBe(messageDriverAction);
    expect(ACTION_REGISTRY["messaging.text_driver"]).toBe(textDriverAction);
    expect(Object.keys(ACTION_REGISTRY).filter((k) => k.startsWith("samsara."))).toEqual([]);
  });

  it("a policy may run them in act (reversible), and confirm asks a dispatcher", () => {
    for (const a of [messageDriverAction, textDriverAction]) {
      expect(modeCeilingForRisk(a.risk)).toBe("act");
      expect(a.sectionRequired).toBe("dispatch");
    }
  });

  it("the app message fits a thread row and the text stays a short text", () => {
    const ok = { driverId: "22222222-2222-4222-8222-222222222222", messageId: "33333333-3333-4333-8333-333333333333", text: "x".repeat(4000) };
    expect(messageDriverAction.input.safeParse(ok).success).toBe(true);
    expect(textDriverAction.input.safeParse(ok).success).toBe(false);
    expect(messageDriverAction.input.safeParse({ ...ok, text: "   " }).success).toBe(false);
  });
});

describe("nextDriverChannel — the plan's recorder cases", () => {
  it("a live app is messaged first", () => {
    expect(nextDriverChannel(base)).toEqual({ step: "driver_app" });
  });

  it("no live device → SMS", () => {
    expect(nextDriverChannel({ ...base, hasLiveApp: false })).toEqual({ step: "sms" });
  });

  it("unread after the wait → SMS only when the playbook allows it", () => {
    const unread = { ...base, appMessage: { read: false, waitOver: true } };
    expect(nextDriverChannel(unread)).toEqual({ step: "sms" });
    expect(nextDriverChannel({ ...unread, smsFallbackAllowed: false })).toEqual({ step: "done" });
  });

  it("before the wait is over, nothing else is sent; a read message is done", () => {
    expect(nextDriverChannel({ ...base, appMessage: { read: false, waitOver: false } })).toEqual({ step: "wait" });
    expect(nextDriverChannel({ ...base, appMessage: { read: true, waitOver: true } })).toEqual({ step: "done" });
  });

  it("a stopped number is never texted, and neither is one never agreed", () => {
    for (const numberState of ["stopped", "none"] as const) {
      expect(nextDriverChannel({ ...base, hasLiveApp: false, numberState })).toEqual({ step: "call" });
      expect(nextDriverChannel({ ...base, appMessage: { read: false, waitOver: true }, numberState })).toEqual({ step: "call" });
    }
  });

  it("outside the texting hours a text is held, not sent and not skipped", () => {
    expect(nextDriverChannel({ ...base, hasLiveApp: false, inTextingHours: false })).toEqual({ step: "hold", reason: "quiet_hours" });
  });
});
