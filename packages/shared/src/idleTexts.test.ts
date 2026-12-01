import { describe, expect, it } from "vitest";
import {
  idleTextDecision,
  idleTextMessage,
  stateFromFormattedLocation,
  type IdleTextFacts,
} from "./idleTexts.js";

/**
 * The idle-text gate (IDLE-TEXTS-PLAN D-IT4, owner rulings Q-IT1–Q-IT9 of 2026-11-30). One test per reason
 * a text is held, and the three texts that may go. Times are Chicago (the truck stands in IL): 18:00Z is
 * noon, inside the 9–20 texting window.
 */
const NOON = new Date("2026-12-01T18:00:00Z");
const ago = (min: number, from = NOON) => new Date(from.getTime() - min * 60_000).toISOString();
const ELGIN = { lat: 42.0372, lng: -88.2812 };

function facts(over: Partial<IdleTextFacts> = {}, idleMin = 25, now = NOON): IdleTextFacts {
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
    ...over,
  };
}
const hold = (f: IdleTextFacts) => (idleTextDecision(f) as { hold?: string }).hold;

describe("idle texts — what goes", () => {
  it("sends the first text at 20 minutes of idle, not before (Q-IT7: Samsara's app message at 15 gets 5 minutes)", () => {
    expect(hold(facts({}, 19))).toBe("counting");
    expect(idleTextDecision(facts({}, 20))).toEqual({ send: "first" });
  });

  it("sends a second text at 60 minutes if still idling, then nothing more until the evening", () => {
    const f = facts({}, 45);
    f.episode.textsSent = [{ kind: "first", at: ago(25) }];
    expect(hold(f)).toBe("not_due");
    const g = facts({}, 61);
    g.episode.textsSent = [{ kind: "first", at: ago(41) }];
    expect(idleTextDecision(g)).toEqual({ send: "second" });
    g.episode.textsSent.push({ kind: "second", at: ago(1) });
    expect(hold(g)).toBe("not_due");
  });

  it("spaces the second text 40 minutes after the first, however long the truck had idled when first judged", () => {
    // Production's first minute, 2026-12-01: trucks first judged past 60 minutes got "second" a minute after "first".
    const f = facts({}, 73);
    f.episode.textsSent = [{ kind: "first", at: ago(1) }];
    expect(hold(f)).toBe("not_due");
    f.episode.textsSent = [{ kind: "first", at: ago(39) }];
    expect(hold(f)).toBe("not_due");
    f.episode.textsSent = [{ kind: "first", at: ago(40) }];
    expect(idleTextDecision(f)).toEqual({ send: "second" });
  });

  it("holds a parked truck whose GPS speed jitters as idling, and a truck rolling past the map's stopped speed as moved", () => {
    const f = facts({}, 30);
    f.episode.latest.speedMph = 0.4;
    expect(idleTextDecision(f)).toEqual({ send: "first" });
    f.episode.latest.speedMph = 3.1;
    expect(hold(f)).toBe("moved");
  });

  it("sends the evening text in the window's last 15 minutes for a stop idling into the night", () => {
    const evening = new Date("2026-12-02T01:50:00Z"); // 19:50 in Chicago
    const f = facts({}, 90, evening);
    f.episode.textsSent = [{ kind: "first", at: ago(70, evening) }, { kind: "second", at: ago(40, evening) }];
    expect(idleTextDecision(f)).toEqual({ send: "evening" });
    f.episode.textsSent.push({ kind: "evening", at: ago(1, evening) });
    expect(hold(f)).toBe("episode_done");
  });

  it("holds every text outside the texting window — night idling is the morning list's", () => {
    expect(hold(facts({}, 25, new Date("2026-12-02T05:00:00Z")))).toBe("quiet_hours");
  });
});

describe("idle texts — what is excused (fail closed)", () => {
  it("is not idling, or has moved, or the data is stale", () => {
    const off = facts();
    off.episode.latest.engineState = "On";
    expect(hold(off)).toBe("not_idle");
    const moved = facts();
    moved.episode.latest = { ...moved.episode.latest, lat: ELGIN.lat + 0.003 };
    expect(hold(moved)).toBe("moved");
    const stale = facts();
    stale.episode.latest.sampledAt = ago(5);
    expect(hold(stale)).toBe("stale_position");
  });

  it("excuses a stop of the truck's own load for its first 60 minutes (Q-IT2), then texts", () => {
    const stop = { ...ELGIN, arrivedOrDueAt: ago(30), leftOrEndsAt: null, arrivedNotDeparted: true };
    expect(hold(facts({ stops: [stop] }, 40))).toBe("at_stop");
    expect(idleTextDecision(facts({ stops: [stop] }, 61))).toEqual({ send: "first" });
    const farAway = { ...stop, lat: ELGIN.lat + 0.05 };
    expect(idleTextDecision(facts({ stops: [farAway] }, 40))).toEqual({ send: "first" });
  });

  it("excuses a stop by its appointment window when McLeod has no arrival yet", () => {
    const due = { ...ELGIN, arrivedOrDueAt: new Date(NOON.getTime() + 3 * 3600_000).toISOString(), leftOrEndsAt: null, arrivedNotDeparted: false };
    expect(hold(facts({ stops: [due] }, 30))).toBe("at_stop");
    const tomorrow = { ...due, arrivedOrDueAt: new Date(NOON.getTime() + 24 * 3600_000).toISOString() };
    expect(idleTextDecision(facts({ stops: [tomorrow] }, 30))).toEqual({ send: "first" });
  });

  it("excuses our yard (a Samsara address tagged yard) for 30 minutes (Q-IT3), circle or polygon", () => {
    const circle = { kind: "circle" as const, center: ELGIN, radiusMeters: 300 };
    expect(hold(facts({ yards: [circle] }, 25))).toBe("at_yard");
    expect(idleTextDecision(facts({ yards: [circle] }, 31))).toEqual({ send: "first" });
    const square = { kind: "polygon" as const, points: [
      { lat: ELGIN.lat - 0.001, lng: ELGIN.lng - 0.001 }, { lat: ELGIN.lat - 0.001, lng: ELGIN.lng + 0.001 },
      { lat: ELGIN.lat + 0.001, lng: ELGIN.lng + 0.001 }, { lat: ELGIN.lat + 0.001, lng: ELGIN.lng - 0.001 },
    ] };
    expect(hold(facts({ yards: [square] }, 25))).toBe("at_yard");
  });

  it("excuses the 30-minute break: off duty or sleeper for the first 35 minutes only (Q-IT1)", () => {
    const rest = (status: "off_duty" | "sleeper", min: number) =>
      facts({ hos: { dutyStatus: status, fetchedAt: ago(2), samsaraDriverId: "d1", onThisTruck: true } }, min);
    expect(hold(rest("off_duty", 30))).toBe("on_break");
    expect(hold(rest("sleeper", 34))).toBe("on_break");
    expect(idleTextDecision(rest("sleeper", 36))).toEqual({ send: "first" });
  });

  it("holds when HOS is missing, stale, or names no driver on this truck", () => {
    expect(hold(facts({ hos: null }))).toBe("hos_unknown");
    expect(hold(facts({ hos: { dutyStatus: "on_duty", fetchedAt: ago(15), samsaraDriverId: "d1", onThisTruck: true } }))).toBe("hos_unknown");
    expect(hold(facts({ hos: { dutyStatus: "on_duty", fetchedAt: ago(2), samsaraDriverId: "d1", onThisTruck: false } }))).toBe("no_driver");
  });

  it("holds a team truck: two drivers logged in, and which one idles it is not known", () => {
    expect(hold(facts({ hos: { dutyStatus: "on_duty", fetchedAt: ago(2), samsaraDriverId: "d1", onThisTruck: true, othersOnTruck: 1 } }))).toBe("two_drivers");
  });

  it("excuses a stop with no coordinates only when McLeod says the truck is there", () => {
    const here = { lat: null, lng: null, arrivedOrDueAt: ago(30), leftOrEndsAt: null, arrivedNotDeparted: true };
    expect(hold(facts({ stops: [here] }, 40))).toBe("at_stop");
    expect(idleTextDecision(facts({ stops: [{ ...here, arrivedNotDeparted: false }] }, 40))).toEqual({ send: "first" });
  });

  it("does not text a driver sleeping in the cold in a truck with no APU (Q-IT8)", () => {
    const cold = (hasApu: boolean) => facts({ airTempF: 30, hasApu, hos: { dutyStatus: "sleeper", fetchedAt: ago(2), samsaraDriverId: "d1", onThisTruck: true } }, 50);
    expect(hold(cold(false))).toBe("sleeper_cold");
    expect(idleTextDecision(cold(true))).toEqual({ send: "first" });
  });

  it("follows the idle engine's weather rule: 20–85 °F, unknown holds, an APU truck has no weather excuse", () => {
    expect(hold(facts({ airTempF: 90 }))).toBe("extreme_temperature");
    expect(hold(facts({ airTempF: 10 }))).toBe("extreme_temperature");
    expect(hold(facts({ airTempF: null }))).toBe("temperature_unknown");
    expect(idleTextDecision(facts({ airTempF: 90, hasApu: true }))).toEqual({ send: "first" });
    expect(idleTextDecision(facts({ airTempF: 84 }))).toEqual({ send: "first" });
  });

  it("holds while PTO runs or is unknown", () => {
    expect(hold(facts({ ptoActive: true }))).toBe("pto_running");
    expect(hold(facts({ ptoActive: null }))).toBe("pto_unknown");
  });

  it("holds when Samsara's incident and HOS name different drivers", () => {
    expect(hold(facts({ incidentDriverId: "d2" }))).toBe("drivers_disagree");
    expect(idleTextDecision(facts({ incidentDriverId: "d1" }))).toEqual({ send: "first" });
  });

  it("holds without a phone, consent, or after STOP", () => {
    expect(hold(facts({ driver: null }))).toBe("no_driver");
    expect(hold(facts({ driver: { phone: null, consent: "agreed", idleTextsToday: [] } }))).toBe("no_phone");
    expect(hold(facts({ driver: { phone: "+1", consent: "none", idleTextsToday: [] } }))).toBe("no_consent");
    expect(hold(facts({ driver: { phone: "+1", consent: "stopped", idleTextsToday: [] } }))).toBe("stopped");
  });

  it("caps a driver at 4 idle texts a day and an hour between stops", () => {
    expect(hold(facts({ driver: { phone: "+1", consent: "agreed", idleTextsToday: [ago(300), ago(240), ago(180), ago(120)] } }))).toBe("driver_cap");
    expect(hold(facts({ driver: { phone: "+1", consent: "agreed", idleTextsToday: [ago(30)] } }))).toBe("driver_gap");
    expect(idleTextDecision(facts({ driver: { phone: "+1", consent: "agreed", idleTextsToday: [ago(90)] } }))).toEqual({ send: "first" });
  });
});

describe("idle texts — the message", () => {
  it("names the carrier, the truck, the minutes and STOP, in one SMS segment", () => {
    const m = idleTextMessage("Silvicom", "816", 22.7, "first");
    expect(m).toBe("Silvicom: truck 816 has been idling 22 min while parked. If you don't need the engine, please turn it off. Reply STOP to end.");
    expect(m.length).toBeLessThanOrEqual(160);
    expect(idleTextMessage("Silvicom", "816", 95, "evening")).toContain("stopping for the night");
  });

  it("reads the state from Samsara's formatted location", () => {
    expect(stateFromFormattedLocation("70 Airport Rd, Elgin, IL, 60123")).toBe("IL");
    expect(stateFromFormattedLocation("E-470, CO, 80019")).toBe("CO");
    expect(stateFromFormattedLocation("40, TN")).toBe("TN");
    expect(stateFromFormattedLocation("somewhere")).toBeNull();
  });
});
