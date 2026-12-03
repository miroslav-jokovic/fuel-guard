import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, modeCeilingForRisk } from "./capabilities/index.js";
import {
  categoriesStartLifts,
  driverMessageCategory,
  driverMessageChoices,
  driverMessageTemplateKey,
  isDriverAppLive,
  messageDriverAction,
  nextDriverChannel,
  optedOutCategories,
  textDriverAction,
  type DriverChannelFacts,
  type DriverMessageOptOutFact,
} from "./driverMessagingContract.js";
import { FOLLOW_UP_CATEGORIES } from "./followUpRules.js";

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

describe("the live-app rule and message categories (ORC-M4, D-ORC37)", () => {
  const now = new Date("2026-12-03T15:00:00Z");

  it("an app is live through seven days of silence and not a minute more; no check-in is not live", () => {
    expect(isDriverAppLive("2026-11-26T15:00:00Z", now)).toBe(true);
    expect(isDriverAppLive("2026-11-26T14:59:00Z", now)).toBe(false);
    expect(isDriverAppLive(null, now)).toBe(false);
    expect(isDriverAppLive("not a date", now)).toBe(false);
  });

  it("a message's category is its template key's namespace, when that is a case category; anything else is uncategorised", () => {
    expect(driverMessageCategory("safety.app.first")).toBe("safety");
    expect(driverMessageCategory("route.text.late_stop")).toBe("route");
    for (const key of [null, undefined, "", "invite", "follow_up_urgent", ".app", "idle_app_first", "fuel.text.x"]) {
      expect(driverMessageCategory(key)).toBeNull();
    }
    // The vocabulary is the desk's own list, not a second one: every case category names messages.
    for (const c of FOLLOW_UP_CATEGORIES) expect(driverMessageCategory(driverMessageTemplateKey(c, "app.first"))).toBe(c);
  });

  it("a template key is built from its category, and a name that is not lower-case words is refused", () => {
    expect(driverMessageTemplateKey("maintenance", "text.second")).toBe("maintenance.text.second");
    expect(() => driverMessageTemplateKey("maintenance", "Text Second")).toThrow(/lower-case/);
  });

  it("the newest fact per category decides, and a START lifts only what a STOP by text recorded", () => {
    const facts: DriverMessageOptOutFact[] = [
      { category: "safety", state: "opted_out", source: "sms_stop", recordedAt: "2026-12-01T10:00:00Z" },
      { category: "safety", state: "resumed", source: "sms_start", recordedAt: "2026-12-01T11:00:00Z" },
      { category: "route", state: "opted_out", source: "driver_app", recordedAt: "2026-12-01T10:00:00Z" },
      { category: "maintenance", state: "opted_out", source: "sms_stop", recordedAt: "2026-12-02T10:00:00Z" },
    ];
    expect([...optedOutCategories(facts)].sort()).toEqual(["maintenance", "route"]);
    expect(categoriesStartLifts(facts)).toEqual(["maintenance"]);
    expect(optedOutCategories([]).size).toBe(0);
  });

  it("the app's list reads every category by the same newest-fact rule a send checks, and says which act stopped it", () => {
    const facts: DriverMessageOptOutFact[] = [
      { category: "idling", state: "opted_out", source: "driver_app", recordedAt: "2026-12-01T10:00:00Z" },
      { category: "safety", state: "opted_out", source: "sms_stop", recordedAt: "2026-12-01T10:00:00Z" },
      { category: "route", state: "opted_out", source: "driver_app", recordedAt: "2026-12-01T10:00:00Z" },
      { category: "route", state: "resumed", source: "driver_app", recordedAt: "2026-12-01T12:00:00Z" },
    ];
    const choices = driverMessageChoices(facts);
    expect(choices.map((c) => c.category)).toEqual([...FOLLOW_UP_CATEGORIES]);
    const by = new Map(choices.map((c) => [c.category, c]));
    expect(by.get("idling")).toEqual({ category: "idling", receiving: false, stoppedBy: "app", since: "2026-12-01T10:00:00Z" });
    expect(by.get("safety")).toEqual({ category: "safety", receiving: false, stoppedBy: "text", since: "2026-12-01T10:00:00Z" });
    expect(by.get("route")).toEqual({ category: "route", receiving: true, stoppedBy: null, since: "2026-12-01T12:00:00Z" });
    expect(by.get("maintenance")).toEqual({ category: "maintenance", receiving: true, stoppedBy: null, since: null });
    // One rule, two readers: the list's "stopped" set is exactly what a send refuses.
    expect(new Set(choices.filter((c) => !c.receiving).map((c) => c.category))).toEqual(optedOutCategories(facts));
  });
});
