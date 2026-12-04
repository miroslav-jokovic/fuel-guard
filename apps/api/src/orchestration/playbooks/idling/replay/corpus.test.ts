import { describe, expect, it } from "vitest";
import type { IdlingFacts } from "@silvicom/shared";
import { PLACEHOLDER_PHONE, anonymiseFacts, compactSteps, fixtureFromRun, makeAnonymiser, recordedDecision, replayPoint, type StepRow } from "./corpus.js";

// ORC-I0: the corpus rules on planted facts. The real corpus's replay (idling.replay.test.ts) proves the same
// over every recorded point; these pin each rule on the case that would break it.

const RUN = "11111111-2222-4333-8444-555555555555";
const ELGIN = { lat: 42.0372, lng: -88.2812 };
const NOW = "2026-12-04T17:00:00.000Z";
const anon = makeAnonymiser("test-key");

function facts(over: Partial<NonNullable<IdlingFacts["gate"]>> = {}, idleMin = 25): IdlingFacts {
  const idleSince = new Date(Date.parse(NOW) - idleMin * 60_000).toISOString();
  return {
    open: true, position: { sampledAt: NOW }, carrier: "Silvicom Inc", unitNumber: "688", idleMinutes: idleMin, place: "1 Example Rd, Testville",
    driverId: "7c636caa-f810-4bee-9b69-857c6fc5d7ce",
    gate: {
      now: NOW as unknown as Date,
      episode: { idleSince, startedAt: ELGIN, latest: { ...ELGIN, sampledAt: NOW, engineState: "Idle", speedMph: 0 }, textsSent: [], state: "IL" },
      hos: { dutyStatus: "on_duty", fetchedAt: NOW, samsaraDriverId: "54718571", onThisTruck: true },
      incidentDriverId: null, stops: [], yards: [], airTempF: 50, hasApu: false, ptoActive: false,
      driver: { phone: "+14709046629", consent: "agreed", idleTextsToday: [] },
      ...over,
    },
  };
}

const point = (f: IdlingFacts, recorded = "send:first") => ({ at: NOW, kind: "act" as const, attempt: 1, recorded, facts: anonymiseFacts(f, anon, RUN) });

describe("anonymiseFacts keeps the gate's answer and drops who and where", () => {
  it("a truck inside a yard still answers at_yard, with no yard outline left", () => {
    const yard = { kind: "polygon" as const, points: [{ lat: 42.03, lng: -88.29 }, { lat: 42.045, lng: -88.29 }, { lat: 42.045, lng: -88.27 }, { lat: 42.03, lng: -88.27 }] };
    const p = point(facts({ yards: [yard] }));
    expect(replayPoint(p)).toBe("hold:at_yard");
    expect(JSON.stringify(p.facts)).not.toContain("-88.29");
  });

  it("a truck outside every yard answers as before, and keeps no yards", () => {
    const far = { kind: "circle" as const, center: { lat: 41.9, lng: -87.85 }, radiusMeters: 200 };
    const p = point(facts({ yards: [far] }));
    expect(replayPoint(p)).toBe("send:first");
    expect((p.facts.gate as { yards: unknown[] }).yards).toEqual([]);
  });

  it("a truck 700 m from its own stop is still at the stop (distances survive the shift)", () => {
    const stop = { lat: ELGIN.lat, lng: ELGIN.lng + 700 / (111_320 * Math.cos((ELGIN.lat * Math.PI) / 180)), arrivedOrDueAt: NOW, leftOrEndsAt: NOW, arrivedNotDeparted: false };
    expect(replayPoint(point(facts({ stops: [stop] })))).toBe("hold:at_stop");
  });

  it("the phone becomes the placeholder, every id a pseudonym, the unit and carrier neutral", () => {
    const f = point(facts({ incidentDriverId: "54718571" })).facts as unknown as IdlingFacts;
    const text = JSON.stringify(f);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(text).not.toContain("4709046629");
    expect(text).not.toContain("Silvicom");
    expect(text).not.toContain("Example Rd");
    expect(f.gate!.driver!.phone).toBe(PLACEHOLDER_PHONE);
    expect(f.unitNumber).toMatch(/^T\d{4}$/);
    // Equal ids stay equal, so "Samsara and HOS name different drivers" compares the same way.
    expect(f.gate!.incidentDriverId).toBe(f.gate!.hos!.samsaraDriverId);
  });

  it("a different incident driver still answers drivers_disagree", () => {
    expect(replayPoint(point(facts({ incidentDriverId: "999" })))).toBe("hold:drivers_disagree");
  });

  it("the same key names the same id the same way; another key does not", () => {
    expect(anon.id("drv", RUN)).toBe(makeAnonymiser("test-key").id("drv", RUN));
    expect(anon.id("drv", RUN)).not.toBe(makeAnonymiser("other").id("drv", RUN));
  });
});

const step = (at: number, kind: string, outcome: string, hold: string | null, key = kind): StepRow => ({
  kind, outcome, hold_reason: hold, step_key: key, attempt: 1, detail: { facts: facts() }, created_at: new Date(Date.parse(NOW) + at * 60_000).toISOString(),
});

describe("compactSteps keeps what the replay needs", () => {
  it("keeps each decision's first appearance since the last send, every send, and the last point", () => {
    const steps = [
      step(0, "verify", "held", "counting"), step(1, "verify", "held", "stale_position"), step(2, "verify", "held", "quiet_hours"),
      step(3, "verify", "held", "stale_position"), step(4, "verify", "done", null, "verify"), step(5, "act", "would_act", null, "first"),
      step(6, "verify", "held", "stale_position"), step(7, "verify", "held", "not_due"), step(8, "verify", "held", "stale_position"),
      step(9, "wait", "done", null), step(10, "verify", "held", "not_due"),
    ];
    expect(compactSteps(steps).map((p) => p.recorded)).toEqual([
      "hold:counting", "hold:stale_position", "hold:quiet_hours", "pass", "send:first", "hold:stale_position", "hold:not_due", "hold:not_due",
    ]);
  });

  it("names an engine rail's hold as the engine's, not the gate's", () => {
    expect(recordedDecision({ kind: "verify", outcome: "held", hold_reason: "in_shop", step_key: "verify" })).toBe("engine:in_shop");
    expect(recordedDecision({ kind: "resolve", outcome: "done", hold_reason: null, step_key: "resolve" })).toBeNull();
  });
});

describe("fixtureFromRun records what happened after the text", () => {
  it("measures the end against the first would-text (D-ORC76's 15 minutes)", () => {
    const run = { id: RUN, created_at: NOW, state: "resolved", outcome: "fixed", reason: null, source_id: "e", vehicle_id: "v", ended_at: NOW, playbook_version: 1 };
    const ep = { id: "e", ended_at: new Date(Date.parse(NOW) + 17 * 60_000).toISOString(), end_reason: "engine_off" as const, idle_minutes: 42, state: "IL" };
    const fx = fixtureFromRun(run, [step(5, "act", "would_act", null, "first")], ep, [{ kind: "first", mode: "sent" }], anon, NOW)!;
    expect(fx.expect).toBe("would_text");
    expect(fx.outcome).toMatchObject({ ended_min_after_first_text: 12, stopped_within_15_min: true, texted_by_idle_texts: ["first"] });
    expect(fx.name).toMatch(/^2026-12-04-[0-9a-f]{10}$/);
  });
});
