import { describe, expect, it } from "vitest";
import type { OpsSourceFreshness } from "@silvicom/shared";
import { T0, opsRunnerWorld as world } from "../../testing/opsRunnerWorld.js";
import { runOne } from "./runner.js";
import { opsTick } from "./scheduler.js";

// ORC-K6b (OPERATIONS-ORCHESTRATOR-PLAN §4b): the breaker per org × source (D-ORC36), change-only verify steps
// (D-ORC43), the tick's metric line (D-ORC42) and the limits' give-back of an action that never went out.

const at = (min: number) => new Date(T0.getTime() + min * 60_000).toISOString();
const CASE = "followups.open_case";
const POSITIONS_BOUND_MS = 10 * 60_000;

/** The test playbook reads `samsara_positions`; its freshness is whatever the test sets `last` to. */
function feeds() {
  let last: string | null = at(-60);
  const reads: string[] = [];
  return {
    set: (v: string | null) => (last = v),
    reads,
    reader: async (orgId: string): Promise<readonly OpsSourceFreshness[]> => {
      reads.push(orgId);
      return [
        { source: "samsara_positions", label: "Truck positions", lastSuccessAt: last, targetMs: POSITIONS_BOUND_MS },
        { source: "samsara_hos", label: "Hours of service", lastSuccessAt: at(-600), targetMs: null }, // switched off: never opens
      ];
    },
  };
}

describe("D-ORC36 — a breaker per org × source", () => {
  it("a stale source holds every run that reads it and opens exactly one case", async () => {
    const f = feeds();
    const w = world({ sourceHealth: f.reader });
    const a = w.store.addRun();
    const b = w.store.addRun({ vehicle_id: "00000000-0000-4000-8000-0000000000c2" });
    const r = await opsTick(w.deps, false);
    expect(r.verdicts).toEqual({ waiting: 2 });
    expect(f.reads).toHaveLength(1); // one freshness read per org per tick, however many of its runs are due
    expect(w.gate).not.toHaveBeenCalled(); // held before gathering: the breaker wraps gather and act
    for (const run of [a, b]) {
      expect(w.store.steps.find((s) => s.run.id === run.id && s.stepKey === "verify")).toMatchObject({ outcome: "held", holdReason: "connector_stale", detail: expect.objectContaining({ source: "samsara_positions" }) });
      expect(w.store.runs.find((x) => x.id === run.id)!.due_at).toBe(at(5));
    }
    const cases = () => w.calls.filter((c) => c.capability === CASE);
    expect(cases()).toHaveLength(1);
    expect(cases()[0]!.request).toMatchObject({ engineCase: "connector_stale", subjectKind: "connector", subjectKey: "samsara_positions", subjectName: "Truck positions", severity: "high" });
    expect(w.calls.filter((c) => c.capability !== CASE)).toEqual([]);

    // Five minutes on, still stale: both runs are held again and no second case is asked for.
    w.advance(5);
    expect((await opsTick(w.deps, false)).verdicts).toEqual({ waiting: 2 });
    expect(cases()).toHaveLength(1);

    // The first fresh read closes it: the runs gather and act.
    f.set(at(5));
    w.advance(5);
    expect((await opsTick(w.deps, false)).verdicts).toEqual({ waiting: 2 });
    expect(w.calls.filter((c) => c.capability === "samsara.message_driver")).toHaveLength(2);
  });

  it("a source one tick past its bound is not open yet, and a failed freshness read opens nothing", async () => {
    const f = feeds();
    f.set(new Date(T0.getTime() - POSITIONS_BOUND_MS - 10_000).toISOString()); // stale on this tick only
    const w = world({ sourceHealth: f.reader });
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls.map((c) => c.capability)).toEqual(["samsara.message_driver"]);

    const failing = world({ sourceHealth: async () => Promise.reject(new Error("feed health: timeout")) });
    failing.store.addRun();
    expect(await runOne(failing.deps, await failing.claim())).toBe("waiting");
    expect(failing.calls.map((c) => c.capability)).toEqual(["samsara.message_driver"]);
  });
});

describe("D-ORC43 — change-only verify steps", () => {
  it("an unchanged hold is written once and then every 15 minutes, a changed one at once", async () => {
    const f = feeds();
    f.set(at(30)); // fresh throughout
    const w = world({ sourceHealth: f.reader });
    w.facts.counting = true; // the "not yet" hold, re-checked every minute (holdRecheckMin 1)
    w.store.addRun();
    const verifies = () => w.store.steps.filter((s) => s.stepKey === "verify").map((s) => `${s.holdReason}@${s.createdAt}`);
    for (let m = 0; m < 20; m++) {
      expect(await runOne(w.deps, await w.claim())).toBe("waiting");
      w.advance(1);
    }
    // Twenty re-checks, two rows: the first, and the heartbeat at 15 minutes.
    expect(verifies()).toEqual([`counting@${at(0)}`, `counting@${at(15)}`]);

    // A source going stale changes the hold: written on the very next re-check.
    f.set(at(-60));
    await runOne(w.deps, await w.claim());
    expect(verifies().at(-1)).toBe(`connector_stale@${at(20)}`);
  });
});

describe("D-ORC42 — the tick's metric line", () => {
  it("says how late the oldest due run was, what the executors answered and which breaker is open how long", async () => {
    const f = feeds();
    const w = world({ sourceHealth: f.reader });
    w.store.addRun({ due_at: at(-3) });
    const r = await opsTick(w.deps, false);
    expect(r.metric).toMatchObject({ opsMetric: "tick", claimed: 1, dueLagSec: 180, leasesExpired: 0, breakersOpen: 1, executorCalls: 1, executorErrors: 0 });
    // Last delivered 60 minutes ago, bound 10 minutes, one tick: open for 49.5 minutes.
    expect(r.metric.breakerOpenMaxMin).toBe(50);
    expect(Object.values(r.metric).every((v) => typeof v === "number" || typeof v === "object" || v === "tick")).toBe(true);

    f.set(at(30));
    w.advance(5);
    w.setNext(async () => ({ kind: "failed", error: "refused: no_phone" }));
    w.store.addRun({ vehicle_id: "00000000-0000-4000-8000-0000000000c2", due_at: at(5) });
    const r2 = await opsTick(w.deps, false);
    expect(r2.metric).toMatchObject({ breakersOpen: 0, breakerOpenMaxMin: 0, executorErrors: 2, executorErrorsBy: { "samsara.message_driver": 2 } });
  });
});

describe("the limits give back what never went out", () => {
  it("an acted step whose action expired or was cancelled no longer counts against the day", async () => {
    const w = world(); // maxDeferMin defaults to recheckAfterMin: an hour's quiet hours expires the send
    w.store.addRun();
    w.setNext(async () => ({ kind: "deferred", until: at(60), reason: "quiet_hours" }));
    await runOne(w.deps, await w.claim());
    expect(w.store.actions[0]!.status).toBe("expired");
    expect(w.store.steps.filter((s) => s.outcome === "acted")).toHaveLength(1);
    expect(await w.store.countActs(w.store.runs[0]!.org_id, "test_playbook", at(-60), null)).toEqual({ acted: 0, approvedPending: 0, unapprovedPending: 0 });
  });
});
