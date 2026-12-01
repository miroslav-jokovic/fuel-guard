import { describe, expect, it } from "vitest";
import {
  episodeDecision,
  episodeStep,
  hosOnTruck,
  idleStopFacts,
  liveAirTempF,
  ptoFromAuxInputs,
  qualifiesAsIdle,
  resumesEndedEpisode,
  stillIdlingAtSend,
  yardFencesFromAddresses,
  type IdlePosition,
} from "./idleTextsDetect.js";

/** The idle-text detector's pure half (IDLE-TEXTS-PLAN IT3, D-IT1–D-IT4). */
const NOW = new Date("2026-12-01T18:00:00Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const ELGIN = { lat: 42.0372, lng: -88.2812 };

function pos(over: Partial<IdlePosition> = {}): IdlePosition {
  return { ...ELGIN, speedMph: 0, sampledAt: ago(0.1), engineState: "Idle", engineStateAt: ago(16), ...over };
}

describe("idle episodes — open, continue, end (D-IT1)", () => {
  it("opens an episode at 15 minutes of idle by the ECU's own clock, standing still", () => {
    expect(qualifiesAsIdle(pos({ engineStateAt: ago(14) }), NOW)).toBe(false);
    expect(episodeStep(null, pos(), NOW)).toEqual({ kind: "open" });
    expect(episodeStep(null, pos({ speedMph: 3.5 }), NOW)).toEqual({ kind: "none" });
    expect(episodeStep(null, pos({ engineState: "On" }), NOW)).toEqual({ kind: "none" });
    expect(episodeStep(null, null, NOW)).toEqual({ kind: "none" });
  });

  it("continues one episode per stop however often it looks", () => {
    const open = { idleSince: ago(16), startedLat: ELGIN.lat, startedLng: ELGIN.lng };
    expect(episodeStep(open, pos(), NOW)).toEqual({ kind: "continue" });
    // The same instant in another spelling is the same episode.
    expect(episodeStep(open, pos({ engineStateAt: ago(16).replace("Z", "+00:00") }), NOW)).toEqual({ kind: "continue" });
  });

  it("ends when the engine stops or leaves idle, the truck moves, or the truck goes silent", () => {
    const open = { idleSince: ago(16), startedLat: ELGIN.lat, startedLng: ELGIN.lng };
    expect(episodeStep(open, pos({ engineState: "Off", engineStateAt: ago(1) }), NOW)).toEqual({ kind: "end", reason: "engine_off", thenOpen: false });
    expect(episodeStep(open, pos({ engineState: "On", engineStateAt: ago(6) }), NOW)).toEqual({ kind: "end", reason: "engine_on", thenOpen: false });
    expect(episodeStep(open, pos({ lat: ELGIN.lat + 0.003 }), NOW)).toEqual({ kind: "end", reason: "moved", thenOpen: false });
    expect(episodeStep(open, pos({ speedMph: 4 }), NOW)).toEqual({ kind: "end", reason: "moved", thenOpen: false });
    expect(episodeStep(open, pos({ sampledAt: ago(31) }), NOW)).toEqual({ kind: "end", reason: "stale", thenOpen: false });
    expect(episodeStep(open, null, NOW)).toEqual({ kind: "end", reason: "stale", thenOpen: false });
    // A short gap keeps it open — the gate holds it as stale meanwhile.
    expect(episodeStep(open, pos({ sampledAt: ago(10) }), NOW)).toEqual({ kind: "continue" });
  });

  it("ends and reopens when the state turned Idle again from a new instant", () => {
    const open = { idleSince: ago(60), startedLat: ELGIN.lat, startedLng: ELGIN.lng };
    expect(episodeStep(open, pos({ engineStateAt: ago(16) }), NOW)).toEqual({ kind: "end", reason: "engine_on", thenOpen: true });
    expect(episodeStep(open, pos({ engineStateAt: ago(2) }), NOW)).toEqual({ kind: "end", reason: "engine_on", thenOpen: false });
  });
});

describe("idle episodes — what production's first minute taught (2026-12-01)", () => {
  it("never opens on a silent truck's last row, however long ago it said Idle", () => {
    // Truck 563's row: Idle since 2026-09-17, its gateway silent since.
    expect(qualifiesAsIdle(pos({ engineStateAt: ago(107_830), sampledAt: ago(107_824) }), NOW)).toBe(false);
    expect(episodeStep(null, pos({ sampledAt: ago(3) }), NOW)).toEqual({ kind: "none" });
    expect(episodeStep(null, pos({ sampledAt: ago(1.5) }), NOW)).toEqual({ kind: "open" });
  });

  it("does not end a stop on a parked truck's GPS speed jitter, only on the map's moving speed", () => {
    const open = { idleSince: ago(16), startedLat: ELGIN.lat, startedLng: ELGIN.lng };
    // Truck 699: 0.4 mph by GPS, standing at the same spot.
    expect(episodeStep(open, pos({ speedMph: 0.425 }), NOW)).toEqual({ kind: "continue" });
    expect(episodeStep(open, pos({ speedMph: 3 }), NOW)).toEqual({ kind: "continue" });
    expect(episodeStep(open, pos({ speedMph: 3.1 }), NOW)).toEqual({ kind: "end", reason: "moved", thenOpen: false });
  });

  it("resumes an ended stop of the same idle instant at the same place, and only that", () => {
    const ended = { idleSince: ago(40), startedLat: ELGIN.lat, startedLng: ELGIN.lng };
    expect(resumesEndedEpisode(ended, pos({ engineStateAt: ago(40) }), NOW)).toBe(true);
    expect(resumesEndedEpisode(ended, pos({ engineStateAt: ago(20) }), NOW)).toBe(false);
    expect(resumesEndedEpisode(ended, pos({ engineStateAt: ago(40), lat: ELGIN.lat + 0.003 }), NOW)).toBe(false);
    expect(resumesEndedEpisode(ended, pos({ engineStateAt: ago(40), sampledAt: ago(5) }), NOW)).toBe(false);
  });
});

describe("idle episodes — a short On inside one stop (Q-IT10)", () => {
  const open = { idleSince: ago(40), startedLat: ELGIN.lat, startedLng: ELGIN.lng, lastCheckedAt: ago(4) };

  it("keeps the stop through an On shorter than 5 minutes that a minute saw, timed by Samsara, and ends it at 5", () => {
    expect(episodeStep(open, pos({ engineState: "On", engineStateAt: ago(4.9) }), NOW)).toEqual({ kind: "pause" });
    expect(episodeStep(open, pos({ engineState: "On", engineStateAt: ago(5) }), NOW)).toEqual({ kind: "end", reason: "engine_on", thenOpen: false });
    // Idle again: 4.5 minutes of On by Samsara's two instants is the same stop; 5 is a new one.
    expect(episodeStep({ ...open, blipOnSince: ago(5) }, pos({ engineStateAt: ago(0.5) }), NOW)).toEqual({ kind: "continue" });
    expect(episodeStep({ ...open, blipOnSince: ago(5.5) }, pos({ engineStateAt: ago(0.5) }), NOW)).toMatchObject({ kind: "end", reason: "engine_on" });
  });

  it("joins an On no minute saw only when it cannot have reached 5 minutes", () => {
    // Last live Idle minute 2 min ago; its sample at most 2 min older: an On of at most 3.5 min.
    expect(episodeStep({ ...open, lastCheckedAt: ago(2) }, pos({ engineStateAt: ago(0.5) }), NOW)).toEqual({ kind: "continue" });
    // Idle again 3.5 min after that minute: the On may have been 5.5 min — a new stop.
    expect(episodeStep({ ...open, lastCheckedAt: ago(4) }, pos({ engineStateAt: ago(0.5) }), NOW)).toMatchObject({ kind: "end", reason: "engine_on" });
    // No last minute known: never joined.
    expect(episodeStep({ ...open, lastCheckedAt: null }, pos({ engineStateAt: ago(0.5) }), NOW)).toMatchObject({ kind: "end", reason: "engine_on" });
  });

  it("still ends a blip that moved the truck, and keeps a joined stop on the minutes after", () => {
    expect(episodeStep(open, pos({ engineState: "On", engineStateAt: ago(1), lat: ELGIN.lat + 0.003 }), NOW)).toEqual({ kind: "end", reason: "moved", thenOpen: false });
    // The minute after a join: the Idle instant is older than the last Idle minute.
    expect(episodeStep({ ...open, lastCheckedAt: ago(1) }, pos({ engineStateAt: ago(3) }), NOW)).toEqual({ kind: "continue" });
  });
});

describe("idle episodes — the row's decision (D-IT3)", () => {
  it("is watching before 20 minutes, held with a reason after, and would-text once a text is decided", () => {
    expect(episodeDecision({ hold: "counting" }, 0, "watch")).toEqual({ decision: "watching", holdReason: "counting" });
    expect(episodeDecision({ hold: "at_stop" }, 0, "watch")).toEqual({ decision: "held", holdReason: "at_stop" });
    expect(episodeDecision({ send: "first" }, 0, "watch")).toEqual({ decision: "would_text", holdReason: null });
    expect(episodeDecision({ hold: "not_due" }, 1, "watch")).toEqual({ decision: "would_text", holdReason: "not_due" });
    expect(episodeDecision({ send: "second" }, 1, "on")).toEqual({ decision: "texted", holdReason: null });
  });
});

describe("idle episodes — facts for the gate (D-IT4, fail closed)", () => {
  const stop = (over: Record<string, unknown> = {}) => ({
    seq: 1, kind: "dropoff", name: "Dock", city: "Elgin", state: "IL", postalCode: "60123",
    appointmentStart: ago(-60), appointmentEnd: ago(-120), arrivedAt: null, lat: ELGIN.lat, lng: ELGIN.lng, ...over,
  });

  it("takes the current load's stops not yet left and the next load's first stop, from the board's plan", () => {
    const facts = idleStopFacts({ currentAhead: [stop({ arrivedAt: ago(20) })], next: { nextStop: stop({ seq: 2, lat: null, lng: null }) } });
    expect(facts).toEqual([
      { lat: ELGIN.lat, lng: ELGIN.lng, arrivedOrDueAt: ago(20), leftOrEndsAt: ago(-120), arrivedNotDeparted: true },
      { lat: null, lng: null, arrivedOrDueAt: ago(-60), leftOrEndsAt: ago(-120), arrivedNotDeparted: false },
    ]);
    expect(idleStopFacts(undefined)).toEqual([]);
    expect(idleStopFacts({ currentAhead: [], next: null })).toEqual([]);
  });

  it("reads our yards from Samsara addresses tagged yard, circle or polygon", () => {
    const yards = yardFencesFromAddresses([
      { addressTypes: ["yard"], geofence: { polygon: { vertices: [{ latitude: 1, longitude: 1 }, { latitude: 1, longitude: 2 }, { latitude: 2, longitude: 2 }] } } },
      { addressTypes: ["yard"], geofence: { circle: { latitude: 3, longitude: 4, radiusMeters: 200 } } },
      { addressTypes: ["riskZone"], geofence: { circle: { latitude: 5, longitude: 6, radiusMeters: 200 } } },
      { addressTypes: ["yard"], geofence: {} },
      null,
    ]);
    expect(yards).toEqual([
      { kind: "polygon", points: [{ lat: 1, lng: 1 }, { lat: 1, lng: 2 }, { lat: 2, lng: 2 }] },
      { kind: "circle", center: { lat: 3, lng: 4 }, radiusMeters: 200 },
    ]);
  });

  it("finds the driver logged into the truck; none, unknown and a team each say so", () => {
    const seat = (id: string, truck: string | null, status: string) => ({ samsaraDriverId: id, samsaraVehicleId: truck, dutyStatus: status, fetchedAt: ago(3) });
    expect(hosOnTruck("t1", [])).toBeNull();
    expect(hosOnTruck("t1", [seat("d1", "t9", "driving")])).toEqual({ dutyStatus: "off_duty", fetchedAt: ago(3), samsaraDriverId: "", onThisTruck: false });
    expect(hosOnTruck("t1", [seat("d1", "t1", "sleeperBed")])).toEqual({ dutyStatus: "sleeper", fetchedAt: ago(3), samsaraDriverId: "d1", onThisTruck: true, othersOnTruck: 0 });
    expect(hosOnTruck("t1", [seat("d1", "t1", "mystery")])).toBeNull();
    const team = hosOnTruck("t1", [seat("d1", "t1", "sleeperBed"), seat("d2", "t1", "onDuty")]);
    expect(team).toMatchObject({ samsaraDriverId: "d2", dutyStatus: "on_duty", othersOnTruck: 1 });
  });

  it("uses Samsara's air temperature only while it is fresh", () => {
    expect(liveAirTempF({ value: 10_000, time: ago(2) }, NOW)).toBe(50);
    expect(liveAirTempF({ value: 10_000, time: ago(45) }, NOW)).toBeNull();
    expect(liveAirTempF(null, NOW)).toBeNull();
  });

  it("reads PTO from an input wired to it, and a truck with none has PTO off as Samsara says", () => {
    expect(ptoFromAuxInputs([])).toBe(false);
    expect(ptoFromAuxInputs([{ name: "Reefer door", value: true }])).toBe(false);
    expect(ptoFromAuxInputs([{ name: "Power Take-Off", value: true }])).toBe(true);
    expect(ptoFromAuxInputs([{ name: "PTO", value: false }])).toBe(false);
    expect(ptoFromAuxInputs([{ name: "PTO", value: null }])).toBeNull();
  });
});

describe("idle texts — the re-check seconds before a send (D-IT5)", () => {
  const live = (over: Record<string, unknown> = {}) => ({ engineState: "Idle" as const, lat: ELGIN.lat, lng: ELGIN.lng, speedMph: 0, at: ago(0.2), ...over });

  it("sends only while Samsara says, now, that the engine idles where the stop began", () => {
    expect(stillIdlingAtSend(ELGIN, live(), NOW)).toBe(true);
    expect(stillIdlingAtSend(ELGIN, live({ engineState: "Off" }), NOW)).toBe(false);
    expect(stillIdlingAtSend(ELGIN, live({ engineState: "On" }), NOW)).toBe(false);
    expect(stillIdlingAtSend(ELGIN, live({ lat: ELGIN.lat + 0.003 }), NOW)).toBe(false);
    expect(stillIdlingAtSend(ELGIN, live({ speedMph: 12 }), NOW)).toBe(false);
  });

  it("holds when Samsara cannot say: no answer, no fix, or a fix older than two minutes", () => {
    expect(stillIdlingAtSend(ELGIN, null, NOW)).toBe(false);
    expect(stillIdlingAtSend(ELGIN, live({ lat: null }), NOW)).toBe(false);
    expect(stillIdlingAtSend(ELGIN, live({ at: ago(3) }), NOW)).toBe(false);
  });
});

