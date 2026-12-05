import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, modeCeilingForRisk } from "./capabilities/index.js";
import {
  categoriesStartLifts,
  driverMessageCategory,
  driverMessageTemplateKey,
  isDriverAppLive,
  messageDriverAction,
  nextDriverChannel,
  notifyDriverAction,
  notifyDriverOutcome,
  notifyWouldStop,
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
});

describe("calls are their own opt-out channel (D-ORC73, 0713)", () => {
  it("\"stop calling\" holds calls and not messages; a STOP to everything holds calls too", () => {
    const facts: DriverMessageOptOutFact[] = [
      { category: "idling", channel: "calls", state: "opted_out", source: "call", recordedAt: "2026-12-04T10:00:00Z" },
      { category: "safety", state: "opted_out", source: "sms_stop", recordedAt: "2026-12-04T10:00:00Z" },
    ];
    expect([...optedOutCategories(facts)]).toEqual(["safety"]);
    expect([...optedOutCategories(facts, "call")].sort()).toEqual(["idling", "safety"]);
  });

  it("a START by text never lifts a \"stop calling\"", () => {
    const facts: DriverMessageOptOutFact[] = [
      { category: "idling", channel: "calls", state: "opted_out", source: "call", recordedAt: "2026-12-04T10:00:00Z" },
      { category: "idling", state: "resumed", source: "sms_start", recordedAt: "2026-12-04T11:00:00Z" },
    ];
    expect(categoriesStartLifts(facts)).toEqual([]);
    expect([...optedOutCategories(facts, "call")]).toEqual(["idling"]);
  });
});

describe("messaging.notify_driver (D-ORC65)", () => {
  it("is in the registry, needs no approval, and a policy may run it in act", () => {
    expect(ACTION_REGISTRY["messaging.notify_driver"]).toBe(notifyDriverAction);
    expect(notifyDriverAction.approval).toBe("none");
    expect(modeCeilingForRisk(notifyDriverAction.risk)).toBe("act");
  });

  it("answers per channel, and is reached when either channel sent", () => {
    const r = notifyDriverOutcome({ outcome: "refused", reason: "no_app_login", communicationId: null }, { outcome: "sent", communicationId: "c" });
    expect(r).toEqual({
      app: { outcome: "refused", reason: "no_app_login", communicationId: null },
      sms: { outcome: "sent", replayed: false, communicationId: "c" },
      reached: true,
    });
    const none = notifyDriverOutcome({ outcome: "opted_out", category: "idling", communicationId: null }, { outcome: "held", reason: "quiet_hours", communicationId: null });
    expect(none).toMatchObject({ app: { outcome: "refused", reason: "opted_out" }, sms: { outcome: "held", reason: "quiet_hours" }, reached: false });
    expect(notifyDriverOutcome({ outcome: "uncertain", communicationId: null }, { outcome: "replayed", communicationId: "c" }))
      .toMatchObject({ app: { outcome: "uncertain" }, sms: { outcome: "sent", replayed: true }, reached: true });
  });
});

describe("notifyWouldStop — Shadow's one reason for a notify_driver (D-ORC110)", () => {
  const go = null;
  const optedOut = { outcome: "opted_out", category: "idling", communicationId: null } as const;
  const quiet = { outcome: "held", reason: "quiet_hours", communicationId: null } as const;
  const noApp = { outcome: "refused", reason: "no_live_app", communicationId: null } as const;
  const noGrant = { outcome: "refused", reason: "not_agreed", communicationId: null } as const;

  it("reaches when either channel would go, as a real send counts reached", () => {
    expect(notifyWouldStop(go, go)).toBeNull();
    expect(notifyWouldStop(noApp, go)).toBeNull();
    expect(notifyWouldStop(go, noGrant)).toBeNull();
  });

  it("an opt-out stops both; a text out of hours stops the message even when the app would post (together)", () => {
    expect(notifyWouldStop(optedOut, optedOut)).toBe("opted_out");
    expect(notifyWouldStop(go, quiet)).toBe("quiet_hours");
  });

  it("with no channel open, the text's refusal names why — it is what reaches drivers today", () => {
    expect(notifyWouldStop(noApp, noGrant)).toBe("not_agreed");
  });
});

