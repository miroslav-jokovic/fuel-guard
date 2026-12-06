import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../../testing/supabaseRecorder.js";
import { readIdlingFactFindings, readIdlingShadowComparison } from "./shadowComparison.js";

// ORC-I2 (lane P's reader for the briefing): the three figures and D-ORC118's wrong-fact count equal a hand count of
// the records. Four stops: both texted (s1), worker only (s2), rule only (s3), both silent (s4). The worker's s2 act
// rests on a driver the truck was not paired with at that instant: one wrong fact.
const ORG = "org-1";
const START = "2026-12-05T06:00:00.000Z";
const END = "2026-12-06T06:00:00.000Z";
const at = (h: number, m = 0) => `2026-12-05T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00.000Z`;

const episode = (id: string, vehicle: string, since: string) => ({ id, vehicle_id: vehicle, idle_since: since, ended_at: null, end_reason: null, idle_minutes: 40, decision: null, hold_reason: null, started_lat: 41, started_lng: -88 });
const run = (id: string, ep: string, vehicle: string) => ({ id, source_id: ep, vehicle_id: vehicle, created_at: at(12) });
const facts = (driverId: string, samsara: string, unit: string, since: string, when: string) => ({
  driverId, unitNumber: unit, idleMinutes: (Date.parse(when) - Date.parse(since)) / 60_000,
  gate: { hos: { samsaraDriverId: samsara, dutyStatus: "on_duty", fetchedAt: when }, episode: { idleSince: since, latest: { lat: 41, lng: -88, sampledAt: when } } },
});
const act = (runId: string, key: string, when: string, f: ReturnType<typeof facts>) => ({ run_id: runId, step_key: key, created_at: when, kind: "act", outcome: "would_act", hold_reason: null, detail: { playbook: "idling", driverId: f.driverId, facts: f } });
const turn = (runId: string, when: string) => ({ run_id: runId, step_key: "turn_1", created_at: when, kind: "turn", outcome: "done", hold_reason: null, detail: { playbook: "idling" } });
const decide = (runId: string, when: string) => ({ run_id: runId, step_key: "decide", created_at: when, kind: "decide", outcome: "done", hold_reason: null, detail: { playbook: "idling", decision: { outcome: "legit", reason: "at_stop" } } });

const S1 = at(12), S2 = at(13), S3 = at(14), S4 = at(15);
const STEPS = [
  turn("r1", at(12, 20)), act("r1", "w_notify_driver_first", at(12, 21), facts("d1", "sd1", "101", S1, at(12, 21))),
  turn("r2", at(13, 20)), act("r2", "w_notify_driver_first", at(13, 21), facts("d2", "sd2", "102", S2, at(13, 21))),
  turn("r3", at(14, 20)), decide("r3", at(14, 21)),
  turn("r4", at(15, 20)), decide("r4", at(15, 21)),
];

function db() {
  const has = (q: RecordedQuery, col: string, val?: unknown) => q.filters().some((f) => f.col === col && (val === undefined || f.val === val));
  return createSupabaseRecorder({
    tables: {
      ops_playbook_runs: [run("r1", "s1", "v1"), run("r2", "s2", "v2"), run("r3", "s3", "v3"), run("r4", "s4", "v4")],
      ops_playbook_steps: (q) => (has(q, "outcome", "would_act") ? STEPS.filter((s) => s.outcome === "would_act") : has(q, "kind") ? STEPS.filter((s) => ["decide", "fallback"].includes(s.kind)) : STEPS),
      idle_texts: [
        { episode_id: "s1", kind: "first", mode: "watch", decided_at: at(12, 21) },
        { episode_id: "s3", kind: "first", mode: "watch", decided_at: at(14, 21) },
      ],
      idle_episodes: [episode("s1", "v1", S1), episode("s2", "v2", S2), episode("s3", "v3", S3), episode("s4", "v4", S4)],
      vehicles: [{ id: "v1", unit_number: "101", samsara_vehicle_id: "sv1" }, { id: "v2", unit_number: "102", samsara_vehicle_id: "sv2" }],
      drivers: [{ id: "d1", samsara_driver_id: "sd1", phone: null }, { id: "d2", samsara_driver_id: "sd2", phone: null }],
      // Truck 102 was driver sd9's at 13:21 — the s2 message would have gone to the wrong driver.
      driver_vehicle_assignments: [
        { vehicle_samsara_id: "sv1", driver_samsara_id: "sd1", start_at: at(6), end_at: null },
        { vehicle_samsara_id: "sv2", driver_samsara_id: "sd9", start_at: at(6), end_at: null },
      ],
      hos_duty_segments: [
        { driver_id: "d1", status: "on_duty", started_at: at(6), ended_at: null },
        { driver_id: "d2", status: "on_duty", started_at: at(6), ended_at: null },
      ],
    },
  });
}

describe("the idling Shadow comparison reader (ORC-I2) — figures equal the records", () => {
  it("both texted and both silent are agreed, one worker-only, one rule-only, and the wrong pairing is counted", async () => {
    const rec = db();
    expect(await readIdlingShadowComparison(rec.client, ORG, START, END)).toEqual({ agreed: 2, workerOnly: 1, ruleOnly: 1, wrongFacts: 1, unverifiedFacts: 0 });
    expectOrgScoped(rec, ORG);
  });

  it("each finding names the fact, both values and both sources", async () => {
    expect(await readIdlingFactFindings(db().client, ORG, START, END)).toEqual([
      expect.objectContaining({ runId: "r2", fact: "pairing", verdict: "wrong", used: "sd2", recorded: "sd9", usedSource: "step facts: driver's Samsara id" }),
    ]);
  });

  it("both sides are read inside the window: the worker's steps are cut at its start exactly as IDLE-TEXTS' texts are", async () => {
    const rec = db();
    await readIdlingShadowComparison(rec.client, ORG, START, END);
    const stepReads = rec.queries.filter((q) => q.table === "ops_playbook_steps");
    expect(stepReads.length).toBeGreaterThan(0);
    for (const q of stepReads) expect(q.ops.map((o) => [o.method, o.args[0]])).toEqual(expect.arrayContaining([["gte", "created_at"], ["lt", "created_at"]]));
  });

  it("a failed read throws, so the briefing stops and names the comparison instead of printing zeros", async () => {
    const rec = createSupabaseRecorder({ tables: { ops_playbook_runs: { error: { message: "boom" } } } });
    await expect(readIdlingShadowComparison(rec.client, ORG, START, END)).rejects.toThrow("boom");
  });
});
