import { describe, expect, it } from "vitest";
import { IDLE_TEXT_HOLDS, idleTextDecision, type IdleTextFacts } from "../../idleTexts.js";
import { isRecheckHold } from "../playbookContract.js";
import { IDLING_FINAL_HOLDS, IDLING_HOLDS, idlingCapability, idlingChannel, idlingDecision, idlingPlaybook, type IdlingFacts, type IdlingHold } from "./idling.js";

// ORC-P1 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC20: "a gate test per hold reason"). The facts mirror idleTexts.test.ts:
// a truck idling 25 minutes at noon Chicago (18:00Z), inside the texting window, every check passing.
const NOON = new Date("2026-12-01T18:00:00Z");
const ago = (min: number, from = NOON) => new Date(from.getTime() - min * 60_000).toISOString();
const ELGIN = { lat: 42.0372, lng: -88.2812 };

function gateFacts(idleMin = 25, now = NOON): IdleTextFacts {
  return {
    now,
    episode: {
      idleSince: ago(idleMin, now),
      startedAt: ELGIN,
      latest: { ...ELGIN, sampledAt: ago(0.2, now), engineState: "Idle", speedMph: 0 },
      textsSent: [],
      state: "IL",
    },
    hos: { dutyStatus: "on_duty", fetchedAt: ago(3, now), samsaraDriverId: "d1", onThisTruck: true },
    incidentDriverId: null,
    stops: [],
    yards: [],
    airTempF: 55,
    hasApu: false,
    ptoActive: false,
    driver: { phone: "+17085550123", consent: "agreed", idleTextsToday: [] },
  };
}

const wrap = (gate: IdleTextFacts, hasLiveApp = false): IdlingFacts => ({
  open: true,
  position: { sampledAt: gate.episode.latest.sampledAt },
  gate,
  hasLiveApp,
  driverId: "00000000-0000-4000-8000-00000000d001",
  carrier: "Silvicom",
  unitNumber: "765",
  idleMinutes: 25,
});

/** One fact changed from "every check passes" so that exactly this hold is the first that fails. */
const HOLD_CASES: Record<IdlingHold, (f: IdleTextFacts) => IdleTextFacts> = {
  not_idle: (f) => ({ ...f, episode: { ...f.episode, latest: { ...f.episode.latest, engineState: "On" } } }),
  moved: (f) => ({ ...f, episode: { ...f.episode, latest: { ...f.episode.latest, speedMph: 12 } } }),
  counting: () => gateFacts(19),
  stale_position: (f) => ({ ...f, episode: { ...f.episode, latest: { ...f.episode.latest, sampledAt: ago(5) } } }),
  at_stop: (f) => ({ ...f, stops: [{ ...ELGIN, arrivedOrDueAt: ago(10), leftOrEndsAt: null, arrivedNotDeparted: true }] }),
  at_yard: (f) => ({ ...f, yards: [{ kind: "circle", center: ELGIN, radiusMeters: 300 }] }),
  on_break: (f) => ({ ...f, hos: { ...f.hos!, dutyStatus: "off_duty" } }),
  hos_unknown: (f) => ({ ...f, hos: null }),
  sleeper_cold: () => {
    const f = gateFacts(40);
    return { ...f, hos: { ...f.hos!, dutyStatus: "sleeper" }, airTempF: 20 };
  },
  extreme_temperature: (f) => ({ ...f, airTempF: 105 }),
  temperature_unknown: (f) => ({ ...f, airTempF: null }),
  pto_running: (f) => ({ ...f, ptoActive: true }),
  pto_unknown: (f) => ({ ...f, ptoActive: null }),
  no_driver: (f) => ({ ...f, hos: { ...f.hos!, onThisTruck: false } }),
  two_drivers: (f) => ({ ...f, hos: { ...f.hos!, othersOnTruck: 1 } }),
  drivers_disagree: (f) => ({ ...f, incidentDriverId: "d2" }),
  no_phone: (f) => ({ ...f, driver: { ...f.driver!, phone: null } }),
  no_consent: (f) => ({ ...f, driver: { ...f.driver!, consent: "none" } }),
  stopped: (f) => ({ ...f, driver: { ...f.driver!, consent: "stopped" } }),
  // 03:00 Chicago: the first text is due, the window is shut.
  quiet_hours: () => gateFacts(25, new Date("2026-12-01T09:00:00Z")),
  episode_done: (f) => ({
    ...f,
    episode: { ...f.episode, textsSent: [{ kind: "first", at: ago(90) }, { kind: "second", at: ago(50) }, { kind: "evening", at: ago(10) }] },
  }),
  driver_cap: (f) => ({ ...f, driver: { ...f.driver!, idleTextsToday: [ago(300), ago(240), ago(180), ago(120)] } }),
  driver_gap: (f) => ({ ...f, driver: { ...f.driver!, idleTextsToday: [ago(30)] } }),
  not_due: (f) => ({ ...f, episode: { ...f.episode, textsSent: [{ kind: "first", at: ago(5) }] } }),
};

describe("idling playbook (ORC-P1) — the gate is idleTextDecision", () => {
  it("acts exactly when idleTextDecision would send", () => {
    expect(idleTextDecision(gateFacts())).toEqual({ send: "first" });
    expect(idlingPlaybook.gate(wrap(gateFacts()))).toEqual({ act: true });
  });

  it.each(Object.keys(HOLD_CASES) as IdlingHold[])("holds with %s, as idleTextDecision does", (h) => {
    const f = HOLD_CASES[h](gateFacts());
    expect(idleTextDecision(f)).toEqual({ hold: h });
    expect(idlingPlaybook.gate(wrap(f))).toEqual({ hold: h });
  });

  it("declares every hold the gate can return, and only those: the send path's own two are not the gate's", () => {
    expect([...IDLING_HOLDS].sort()).toEqual((Object.keys(HOLD_CASES) as IdlingHold[]).sort());
    expect(Object.keys(IDLE_TEXT_HOLDS).filter((h) => !IDLING_HOLDS.includes(h as IdlingHold)).sort()).toEqual(["handed_to_playbook", "send_failed", "stopped_before_text"]);
  });

  it("re-checks every hold but STOP, a minute later — IDLE-TEXTS' cadence (ORC-K3b)", () => {
    for (const h of IDLING_HOLDS) expect(isRecheckHold(idlingPlaybook, h)).toBe(!IDLING_FINAL_HOLDS.includes(h));
    expect(IDLING_FINAL_HOLDS).toEqual(["stopped"]);
    expect(idlingPlaybook.holdRecheckMin).toBe(1);
  });

  it("a closed episode's facts answer not_idle rather than throwing", () => {
    expect(idlingDecision({ ...wrap(gateFacts()), open: false, gate: null })).toEqual({ hold: "not_idle" });
  });
});

describe("idling playbook v2 (ORC-P2) — the channel choice replaces the SMS consent check (D-ORC18)", () => {
  const live = (f: IdleTextFacts) => wrap(f, true);

  it("is version 2 and may use both channels: our driver app, then SMS", () => {
    expect(idlingPlaybook.version).toBe(2);
    expect(idlingPlaybook.actions).toEqual(["messaging.message_driver", "messaging.text_driver"]);
  });

  it("a driver with a live app is messaged in the app, whatever the texting consent", () => {
    for (const consent of ["none", "agreed"] as const) {
      const f = live({ ...gateFacts(), driver: { ...gateFacts().driver!, consent } });
      expect(idlingPlaybook.gate(f)).toEqual({ act: true });
      expect(idlingCapability(idlingChannel(f))).toBe("messaging.message_driver");
    }
    // No phone on the roster: the app still reaches them.
    const noPhone = live({ ...gateFacts(), driver: { ...gateFacts().driver!, phone: null, consent: "none" } });
    expect(idlingPlaybook.gate(noPhone)).toEqual({ act: true });
  });

  it("a driver without a live app is texted only on an agreed number; otherwise held with the line's own reason", () => {
    const agreed = wrap(gateFacts());
    expect(idlingPlaybook.gate(agreed)).toEqual({ act: true });
    expect(idlingCapability(idlingChannel(agreed))).toBe("messaging.text_driver");
    expect(idlingPlaybook.gate(wrap(HOLD_CASES.no_consent(gateFacts())))).toEqual({ hold: "no_consent" });
    expect(idlingPlaybook.gate(wrap(HOLD_CASES.no_phone(gateFacts())))).toEqual({ hold: "no_phone" });
  });

  it("Q-ORC16: an idling opt-out holds on both channels; the line's own STOP holds texting only; outside texting hours both are held", () => {
    const optedOut = (f: IdleTextFacts): IdleTextFacts => ({ ...f, driver: { ...f.driver!, optedOut: true } });
    expect(idlingPlaybook.gate(live(optedOut(gateFacts())))).toEqual({ hold: "stopped" });
    expect(idlingPlaybook.gate(wrap(optedOut(gateFacts())))).toEqual({ hold: "stopped" });
    // A number stopped after another category's text: no SMS, but the app still carries idle reminders.
    expect(idlingPlaybook.gate(wrap(HOLD_CASES.stopped(gateFacts())))).toEqual({ hold: "stopped" });
    expect(idlingPlaybook.gate(live(HOLD_CASES.stopped(gateFacts())))).toEqual({ act: true });
    expect(idlingPlaybook.gate(live(HOLD_CASES.quiet_hours(gateFacts())))).toEqual({ hold: "quiet_hours" });
  });

  it("every other hold is the gate's, on either channel", () => {
    for (const h of IDLING_HOLDS.filter((x) => !["no_phone", "no_consent", "stopped"].includes(x))) {
      expect(idlingPlaybook.gate(live(HOLD_CASES[h](gateFacts())))).toEqual({ hold: h });
    }
  });

  it("names no capability for a step that sends nothing", () => {
    expect(idlingCapability({ step: "call" })).toBeNull();
    expect(idlingCapability({ step: "hold", reason: "quiet_hours" })).toBeNull();
    expect(idlingCapability(idlingChannel({ ...wrap(gateFacts()), gate: null }))).toBeNull();
  });
});
