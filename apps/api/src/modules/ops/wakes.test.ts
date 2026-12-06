import { afterEach, describe, expect, it, vi } from "vitest";
import { OPS_CALL_SUMMARY_EVENT_KEY, OPS_WAKE_EVENTS } from "@silvicom/shared";
import { opsRunnerWorld as world } from "../../testing/opsRunnerWorld.js";
import { runOne } from "./runner.js";
import { opsTick } from "./scheduler.js";
import { elapsedWaits, sweepWakes } from "./wakes.js";

// ORC-W2 (OPERATIONS-ORCHESTRATOR-PLAN §8): "Test: reply wakes run within one tick; STOP never wakes it to act." and,
// for lane V's call-end hook, "call's summary wakes its run once; STOP/opt-out in summary never makes it act".
// The SQL's rules are 0725's matrix (supabase/tests/ops-wake-on-call-end.test.mjs, and 0719's before it); these are
// the runner's side, on the memory store that mirrors them.

const EVENT = "11111111-2222-4333-8444-555555555555";

afterEach(() => vi.restoreAllMocks());

describe("ORC-W2 — a driver's answer wakes the run within one tick", () => {
  it("a reply wakes the run within one tick: the same tick sweeps, claims and walks it, as a new cycle", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const w = world();
    const run = w.store.addRun();
    await opsTick(w.deps, false); // cycle 1: the playbook texts the driver and waits 15 minutes
    expect(w.calls).toHaveLength(1);
    expect(w.store.runs[0]!.state).toBe("waiting");

    w.advance(2);
    expect((await opsTick(w.deps, false)).claimed).toBe(0); // asleep: nothing is due for 13 more minutes

    w.store.answers.push({ eventId: EVENT, runId: run.id, kind: "replied" });
    const r = await opsTick(w.deps, false);
    expect([r.woken, r.claimed, r.metric.woken]).toEqual([1, 1, 1]);
    expect(w.store.steps.find((s) => s.stepKey === `wake_${EVENT.replace(/-/g, "")}`)).toMatchObject({ kind: "recheck", outcome: "done", detail: { woke: "replied" } });
    // A new cycle: the run may answer the driver, under a new action key — not the cycle-1 key, which would send nothing.
    expect(w.calls).toHaveLength(2);
    expect(w.calls[1]!.key).not.toBe(w.calls[0]!.key);
    expect(w.calls.map((c) => c.key.split(":").at(-1))).toEqual(["1", "2"]);
  });

  it("the same answer never wakes the run twice across overlapping sweeps", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const w = world();
    const run = w.store.addRun();
    await opsTick(w.deps, false);
    w.advance(1);
    w.store.answers.push({ eventId: EVENT, runId: run.id, kind: "replied", at: w.now().toISOString() });
    expect((await opsTick(w.deps, false)).woken).toBe(1);
    w.advance(0.5);
    const again = await opsTick(w.deps, false);
    expect([again.woken, again.claimed]).toEqual([0, 0]);
    expect(w.calls).toHaveLength(2);
  });

  it("STOP never wakes the run to act: an opt-out is not a wake kind, and the store refuses a sweep that names it", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const w = world();
    const run = w.store.addRun();
    await opsTick(w.deps, false);
    w.advance(2);
    w.store.answers.push({ eventId: EVENT, runId: run.id, kind: "opted_out" });
    const r = await opsTick(w.deps, false);
    expect([r.woken, r.claimed]).toEqual([0, 0]);
    expect(w.calls).toHaveLength(1);
    expect(OPS_WAKE_EVENTS.map((e) => e.kind)).not.toContain("opted_out");
    await expect(w.store.wakeFromEvents(w.now().toISOString(), [{ kind: "replied" }, { kind: "opted_out" }])).rejects.toThrow(/22023/);
  });

  it("a run mid-turn is not woken; a re-claim after a crash finds the SAME cycle and sends nothing twice", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const w = world();
    const run = w.store.addRun();
    w.store.crashOn("settleRun"); // the process dies after the cycle's wait step, before its settle
    await expect(runOne(w.deps, await w.claim())).rejects.toThrow(/process died/);
    expect(w.store.runs[0]!.state).toBe("running");
    w.store.answers.push({ eventId: EVENT, runId: run.id, kind: "replied" });
    w.store.expireLease(run.id);
    const r = await opsTick(w.deps, false);
    expect(r.woken).toBe(0); // it was running: the sweep leaves it
    expect(w.calls).toHaveLength(1); // the re-claim replayed cycle 1 and sent nothing new
    expect(w.store.runs[0]!.state).toBe("waiting");
    // Settled now: the next sweep wakes it for the answer still inside the look-back, as a new cycle.
    w.advance(1);
    const next = await opsTick(w.deps, false);
    expect([next.woken, next.claimed]).toEqual([1, 1]);
    expect(w.calls).toHaveLength(2);
  });

  it("a sweep that fails costs the tick nothing: runs due anyway are claimed, and the metric says -1", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const w = world();
    w.store.addRun();
    w.store.crashOn("wakeFromEvents");
    const r = await opsTick(w.deps, false);
    expect([r.woken, r.metric.woken, r.claimed]).toEqual([null, -1, 1]);
    expect(err.mock.calls.some((c) => String(c[0]).includes("wake sweep failed"))).toBe(true);
    expect(await sweepWakes(w.store, w.now())).toBe(0);
  });
});

describe("ORC-W2 — a call's end wakes the run that placed it (lane V's hook, 0725)", () => {
  const CALL = "22222222-3333-4444-8555-666666666666";
  it("a call's summary wakes its run once, within one tick, as a new cycle; the line closing before it wakes nothing", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const w = world();
    const run = w.store.addRun();
    await opsTick(w.deps, false);
    w.advance(2);
    w.store.answers.push({ eventId: EVENT, runId: run.id, kind: "answered", key: "status:answered" });
    w.store.answers.push({ eventId: "33333333-4444-4555-8666-777777777777", runId: run.id, kind: "completed", key: "status:completed" });
    expect((await opsTick(w.deps, false)).woken).toBe(0); // the line closed; the summary is not written yet
    w.store.answers.push({ eventId: CALL, runId: run.id, kind: "completed", key: OPS_CALL_SUMMARY_EVENT_KEY });
    const r = await opsTick(w.deps, false);
    expect([r.woken, r.claimed]).toEqual([1, 1]);
    expect(w.store.steps.find((s) => s.stepKey === `wake_${CALL.replace(/-/g, "")}`)).toMatchObject({ kind: "recheck", detail: { woke: OPS_CALL_SUMMARY_EVENT_KEY } });
    expect(w.calls.map((c) => c.key.split(":").at(-1))).toEqual(["1", "2"]);
    w.advance(0.5);
    expect((await opsTick(w.deps, false)).woken).toBe(0); // once
  });

  it("STOP in a call never makes the run act: its opt-out and its summary saying optedOut wake nothing", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const w = world();
    const run = w.store.addRun();
    await opsTick(w.deps, false);
    w.advance(2);
    w.store.answers.push({ eventId: EVENT, runId: run.id, kind: "opted_out", key: "optout:scan" });
    w.store.answers.push({ eventId: CALL, runId: run.id, kind: "completed", key: OPS_CALL_SUMMARY_EVENT_KEY, optedOut: true });
    const r = await opsTick(w.deps, false);
    expect([r.woken, r.claimed]).toEqual([0, 0]);
    expect(w.calls).toHaveLength(1);
  });
});

describe("elapsedWaits — a wake ends the wait it cut short", () => {
  const now = new Date("2026-12-04T22:00:00Z");
  it("counts waits whose due time passed, and waits written before a later wake", () => {
    expect(elapsedWaits([{ kind: "wait", dueAt: "2026-12-04T21:59:00Z", at: "2026-12-04T21:44:00Z" }], now)).toBe(1);
    expect(elapsedWaits([{ kind: "wait", dueAt: "2026-12-04T22:10:00Z", at: "2026-12-04T21:55:00Z" }], now)).toBe(0);
    expect(elapsedWaits([
      { kind: "wait", dueAt: "2026-12-04T22:10:00Z", at: "2026-12-04T21:55:00Z" },
      { kind: "recheck", dueAt: null, at: "2026-12-04T21:58:00.123456+00:00" },
    ], now)).toBe(1);
  });
  it("a wait written AFTER the newest wake is still running", () => {
    expect(elapsedWaits([
      { kind: "recheck", dueAt: null, at: "2026-12-04T21:50:00Z" },
      { kind: "wait", dueAt: "2026-12-04T22:10:00Z", at: "2026-12-04T21:55:00Z" },
    ], now)).toBe(0);
  });
  it("compares instants, not text: PostgREST's +00:00 and JavaScript's Z agree", () => {
    expect(elapsedWaits([
      { kind: "wait", dueAt: "2026-12-04T22:10:00.000Z", at: "2026-12-04T21:58:00.5+00:00" },
      { kind: "recheck", dueAt: null, at: "2026-12-04T21:58:00.6Z" },
    ], now)).toBe(1);
  });
});
