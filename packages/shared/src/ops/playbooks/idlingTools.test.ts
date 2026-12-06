import { describe, expect, it } from "vitest";
import { IDLE_THRESHOLD_DEFAULTS } from "../../idleScoring.js";
import { AT_STOP_EXCUSED_MIN, IDLE_TEXT_HOLDS, SLEEPER_COLD_F, type IdleTextFacts } from "../../idleTexts.js";
import { IDLING_HOLDS } from "./idling.js";
import type { OpenIdlingFacts } from "./idlingTools.js";
import { IDLING_LEGIT_REASONS, IDLING_READ_TOOLS, idlingPolicy, ruleAnswer, stopContext, driverOnTruck } from "./idlingTools.js";

// ORC-I1's read tools (D-ORC69: the policy is read, not restated). The replay over the real corpus is
// apps/api/src/orchestration/playbooks/idling/idlingTools.replay.test.ts.

const NOW = new Date("2026-12-01T17:00:00Z");
const ELGIN = { lat: 40, lng: -100 };
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();

function facts(over: Partial<IdleTextFacts> = {}): OpenIdlingFacts {
  return {
    open: true, position: { sampledAt: ago(0.2) }, driverId: "d", carrier: "C", unitNumber: "816", idleMinutes: 25,
    gate: {
      now: NOW,
      episode: { idleSince: ago(25), startedAt: ELGIN, latest: { ...ELGIN, sampledAt: ago(0.2), engineState: "Idle", speedMph: 0 }, textsSent: [], state: "IL" },
      hos: { dutyStatus: "on_duty", fetchedAt: ago(3), samsaraDriverId: "s", onThisTruck: true },
      incidentDriverId: null, stops: [], yards: [], airTempF: 50, hasApu: false, ptoActive: false,
      driver: { phone: "+15555550100", consent: "agreed", idleTextsToday: [] },
      ...over,
    },
  };
}

describe("the idling policy the worker reads (D-ORC69)", () => {
  it("offers exactly the gate's excusing holds, in its labels, plus a stated mechanical reason — never DPF", () => {
    const policy = IDLING_LEGIT_REASONS.filter((r) => r.key !== "stated_mechanical_reason");
    for (const r of policy) {
      expect(IDLING_HOLDS).toContain(r.key);
      expect(r.label).toBe(IDLE_TEXT_HOLDS[r.key as keyof typeof IDLE_TEXT_HOLDS]);
    }
    expect(IDLING_LEGIT_REASONS.map((r) => r.key)).toContain("stated_mechanical_reason");
    expect(JSON.stringify(idlingPolicy()).toLowerCase()).not.toContain("dpf");
  });

  it("states the ruled figures from their constants (Q-IT8: sleeper below 35 °F, comfort band 20–85 °F)", () => {
    const p = idlingPolicy();
    expect(p.sleeper_cold_below_f).toBe(SLEEPER_COLD_F);
    expect(p.comfort_band_f).toEqual({ low: IDLE_THRESHOLD_DEFAULTS.climateLowF, high: IDLE_THRESHOLD_DEFAULTS.climateHighF });
    expect(IDLING_LEGIT_REASONS.find((r) => r.key === "at_stop")!.when).toContain(`${AT_STOP_EXCUSED_MIN} min`);
    expect(IDLING_LEGIT_REASONS.find((r) => r.key === "sleeper_cold")!.when).toContain(`${SLEEPER_COLD_F} °F`);
  });
});

describe("the read tools", () => {
  it("every tool's output fits its own schema", () => {
    for (const t of IDLING_READ_TOOLS) expect(() => t.output.parse(t.read(facts()))).not.toThrow();
  });

  it("an 11-minute-old duty status is not fresh (D-ORC71)", () => {
    const f = facts({ hos: { dutyStatus: "on_duty", fetchedAt: ago(11), samsaraDriverId: "s", onThisTruck: true } });
    expect(driverOnTruck(f)).toMatchObject({ hos_fresh: false, hos_age_min: 11 });
  });

  it("measures a load stop's distance and says whether it is within the stop radius", () => {
    const near = { lat: ELGIN.lat + 0.004, lng: ELGIN.lng, arrivedOrDueAt: ago(10), leftOrEndsAt: null, arrivedNotDeparted: false };
    const out = stopContext(facts({ stops: [near] }));
    expect(out.load_stops[0]).toMatchObject({ within_stop_radius: true });
    expect(out.load_stops[0]!.distance_m).toBeGreaterThan(400);
  });

  // The 2026-12-05 Shadow day: truck 701 was 70 m from a stop whose appointment was two days off, and the worker
  // closed it as "at a stop". Near is not enough: the stop excuses only inside its time window, as the rule says.
  it("a stop that is near but whose appointment is days away does not count as at the stop now; one due within the window does", () => {
    const days = new Date(NOW.getTime() + 2 * 24 * 60 * 60_000).toISOString();
    const far = { lat: ELGIN.lat + 0.0006, lng: ELGIN.lng, arrivedOrDueAt: days, leftOrEndsAt: days, arrivedNotDeparted: false };
    const due = { ...far, arrivedOrDueAt: ago(10), leftOrEndsAt: null };
    const out = stopContext(facts({ stops: [far, due] }));
    expect(out.load_stops.map((s) => [s.within_stop_radius, s.counts_as_at_stop_now])).toEqual([[true, false], [true, true]]);
  });

  it("reports the fixed rule's answer in its own words", () => {
    expect(ruleAnswer(facts())).toEqual({ rule_says: "message", message_kind: "first", hold: null, hold_label: null });
    expect(ruleAnswer(facts({ airTempF: 10 }))).toMatchObject({ rule_says: "hold", hold: "extreme_temperature" });
  });
});
