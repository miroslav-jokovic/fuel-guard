import { describe, expect, it } from "vitest";
import { centralDay, compareStop, summariseDays, workerSide, type StopEpisode, type StopRun, type StopStep, type StopText } from "./shadowCompare.js";

// The Shadow comparison GREEN's email quotes: per stop, the worker's would-be act against IDLE-TEXTS'. Synthetic rows
// in the shapes production records (`ops_playbook_steps`, `idle_texts`, `idle_episodes`) — no production data.

const ep = (id: string, over: Partial<StopEpisode> = {}): StopEpisode => ({ id, vehicle_id: `veh-${id}`, idle_since: "2026-12-05T15:00:00Z", ended_at: "2026-12-05T16:00:00Z", end_reason: "engine_off", idle_minutes: 60, decision: null, hold_reason: null, ...over });
const text = (episode_id: string, kind: StopText["kind"], at: string, mode: StopText["mode"] = "watch"): StopText => ({ episode_id, kind, mode, decided_at: at });
const run = (id: string, source: string): StopRun => ({ id, source_id: source, created_at: "2026-12-05T15:00:30Z" });
const step = (run_id: string, kind: string, at: string, over: Partial<StopStep> = {}): StopStep => ({ run_id, kind, outcome: "done", hold_reason: null, step_key: kind, created_at: at, ...over });
const wouldAct = (run_id: string, key: string, at: string) => step(run_id, "act", at, { outcome: "would_act", step_key: key });

describe("the idling Shadow comparison (per stop)", () => {
  it("both sides text: agreement 'both', the first kinds, and the minutes from IDLE-TEXTS' text to the worker's", () => {
    const c = compareStop(ep("e1"), [text("e1", "first", "2026-12-05T15:20:00Z")], [run("r1", "e1")], [
      step("r1", "turn", "2026-12-05T15:22:00Z"),
      wouldAct("r1", "w_notify_driver_first", "2026-12-05T15:23:00Z"),
    ]);
    expect(c).toMatchObject({ agreement: "both", firstMessageDeltaMin: 3, worker: { verdict: "message", kinds: ["first"], turns: 1 }, texts: { verdict: "text", kinds: ["first"] } });
  });

  it("the worker closes as legit where IDLE-TEXTS texts: texts_only, with the worker's reason", () => {
    const c = compareStop(ep("e2"), [text("e2", "first", "2026-12-05T15:20:00Z")], [run("r2", "e2")], [
      step("r2", "turn", "2026-12-05T15:21:00Z"),
      step("r2", "decide", "2026-12-05T15:21:30Z", { decision: { outcome: "legit", reason: "at_stop" } }),
    ]);
    expect(c).toMatchObject({ agreement: "texts_only", worker: { verdict: "legit", detail: "at_stop" } });
  });

  it("a fallback's code-rule message counts as the worker's side only after it was woken; before the worker existed it does not", () => {
    const woken = workerSide([run("r3", "e3")], [step("r3", "turn", "2026-12-05T15:20:00Z"), step("r3", "fallback", "2026-12-05T15:20:05Z", { fallbackReason: "timeout" }), wouldAct("r3", "first", "2026-12-05T15:20:06Z")]);
    expect(woken).toMatchObject({ verdict: "rule_message", kinds: ["first"], detail: "timeout" });
    const ruleOnly = workerSide([run("r4", "e4")], [wouldAct("r4", "first", "2026-12-05T15:20:06Z"), step("r4", "verify", "2026-12-05T15:30:00Z", { outcome: "held", hold_reason: "on_break" })]);
    expect(ruleOnly).toMatchObject({ verdict: "not_woken", detail: "on_break" });
  });

  it("a rail-held stop is not_woken with its most frequent hold; IDLE-TEXTS' refused send is no text: both quiet is 'neither'", () => {
    const c = compareStop(ep("e5"), [text("e5", "first", "2026-12-05T15:20:00Z", "failed")], [run("r5", "e5")], [
      step("r5", "verify", "2026-12-05T15:10:00Z", { outcome: "held", hold_reason: "quiet_hours" }),
      step("r5", "verify", "2026-12-05T15:11:00Z", { outcome: "held", hold_reason: "quiet_hours" }),
      step("r5", "verify", "2026-12-05T15:12:00Z", { outcome: "held", hold_reason: "on_break" }),
    ]);
    expect(c).toMatchObject({ agreement: "neither", worker: { verdict: "not_woken", detail: "quiet_hours" }, texts: { verdict: "no_text" } });
  });

  it("a stop the playbook never ran on is reported as one side missing, never dropped", () => {
    expect(compareStop(ep("e6"), [text("e6", "first", "2026-12-05T15:20:00Z")], [], []).agreement).toBe("one_side_missing");
  });

  it("the day is the Central calendar day the stop began on", () => {
    expect(centralDay("2026-12-05T05:30:00Z")).toBe("2026-12-04");
    expect(centralDay("2026-12-05T06:30:00Z")).toBe("2026-12-05");
  });
});

describe("the idling Shadow comparison (per day)", () => {
  it("counts each agreement, agreement % over stops both sides judged, same first kind and the median delta", () => {
    const both = (id: string, wMin: number) => compareStop(ep(id), [text(id, "first", "2026-12-05T15:20:00Z")], [run(`r${id}`, id)], [step(`r${id}`, "turn", "2026-12-05T15:19:00Z"), wouldAct(`r${id}`, "w_notify_driver_first", new Date(Date.parse("2026-12-05T15:20:00Z") + wMin * 60_000).toISOString())]);
    const textsOnly = compareStop(ep("t"), [text("t", "first", "2026-12-05T15:20:00Z")], [run("rt", "t")], [step("rt", "turn", "2026-12-05T15:19:00Z"), step("rt", "decide", "2026-12-05T15:19:30Z", { decision: { outcome: "waiting" } })]);
    const missing = compareStop(ep("m"), [], [], []);
    const [d] = summariseDays([both("a", 1), both("b", 5), textsOnly, missing]);
    expect(d).toMatchObject({ day: "2026-12-05", stops: 4, workerWoken: 3, turns: 3, both: 2, textsOnly: 1, workerOnly: 0, neither: 0, oneSideMissing: 1, agreePct: 67, sameFirstKind: 2, medianDeltaMin: 3, textsOnlyBecause: { waiting: 1 } });
  });
});
