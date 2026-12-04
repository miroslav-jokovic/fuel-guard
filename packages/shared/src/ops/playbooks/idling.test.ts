import { describe, expect, it } from "vitest";
import { IDLE_TEXT_HOLDS, idleTextDecision, type IdleTextFacts } from "../../idleTexts.js";
import { isRecheckHold } from "../playbookContract.js";
import { IDLING_FINAL_HOLDS, IDLING_HOLDS, idleTextsHandedOver, idlingDecision, idlingPlaybook, type IdlingFacts, type IdlingHold } from "./idling.js";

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

const wrap = (gate: IdleTextFacts): IdlingFacts => ({
  open: true,
  position: { sampledAt: gate.episode.latest.sampledAt },
  gate,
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

describe("idleTextsHandedOver (D-ORC45: one-way)", () => {
  it("hands over once the org's own idling setting may act, and not while it only watches", () => {
    expect(idleTextsHandedOver({ playbookMode: "act", everActed: false })).toBe(true);
    expect(idleTextsHandedOver({ playbookMode: "confirm", everActed: false })).toBe(true);
    expect(idleTextsHandedOver({ playbookMode: "watch", everActed: false })).toBe(false);
    expect(idleTextsHandedOver({ playbookMode: "off", everActed: false })).toBe(false);
    // No row is the default mode (watch).
    expect(idleTextsHandedOver({ playbookMode: null, everActed: false })).toBe(false);
  });

  it("never hands sending back after the worker acted, whatever the setting says now", () => {
    for (const mode of ["off", "watch", null] as const) expect(idleTextsHandedOver({ playbookMode: mode, everActed: true })).toBe(true);
  });
});
