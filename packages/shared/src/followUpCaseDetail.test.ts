import { describe, expect, it } from "vitest";
import { FOLLOW_UP_ENGINE_HOLD_LABELS, FOLLOW_UP_RUN_STEP_KIND_LABELS, FOLLOW_UP_RUN_STEP_OUTCOME_LABELS, FOLLOW_UP_RUN_STATE_LABELS, groupRunSteps, runHoldText } from "./followUpCaseDetail.js";
import { OPS_ENGINE_HOLDS } from "./ops/playbookContract.js";
import { OPS_STEP_KINDS, OPS_STEP_OUTCOMES } from "./ops/actionState.js";
import { OPS_RUN_STATES } from "./ops/runState.js";

describe("a run's history in the desk's words (ORC-C3)", () => {
  it("names every step kind, step outcome and run state", () => {
    expect(Object.keys(FOLLOW_UP_RUN_STEP_KIND_LABELS).sort()).toEqual([...OPS_STEP_KINDS].sort());
    expect(Object.keys(FOLLOW_UP_RUN_STEP_OUTCOME_LABELS).sort()).toEqual([...OPS_STEP_OUTCOMES].sort());
    expect(Object.keys(FOLLOW_UP_RUN_STATE_LABELS).sort()).toEqual([...OPS_RUN_STATES].sort());
  });

  it("folds a minute-by-minute re-check into one row, and keeps every change as its own row, in order", () => {
    const at = (m: number) => new Date(Date.parse("2026-12-03T10:00:00Z") + m * 60_000).toISOString();
    const held = (m: number) => ({ kind: "verify" as const, outcome: "held" as const, holdReason: "counting", createdAt: at(m) });
    const steps = [
      { kind: "detect" as const, outcome: "done" as const, holdReason: null, createdAt: at(0) },
      held(1), held(2), held(3),
      { kind: "verify" as const, outcome: "done" as const, holdReason: null, createdAt: at(20) },
      { kind: "act" as const, outcome: "would_act" as const, holdReason: null, createdAt: at(20) },
      held(21),
    ];
    expect(groupRunSteps(steps)).toEqual([
      { kind: "detect", outcome: "done", holdReason: null, wouldStop: null, woke: null, count: 1, firstAt: at(0), lastAt: at(0) },
      { kind: "verify", outcome: "held", holdReason: "counting", wouldStop: null, woke: null, count: 3, firstAt: at(1), lastAt: at(3) },
      { kind: "verify", outcome: "done", holdReason: null, wouldStop: null, woke: null, count: 1, firstAt: at(20), lastAt: at(20) },
      { kind: "act", outcome: "would_act", holdReason: null, wouldStop: null, woke: null, count: 1, firstAt: at(20), lastAt: at(20) },
      { kind: "verify", outcome: "held", holdReason: "counting", wouldStop: null, woke: null, count: 1, firstAt: at(21), lastAt: at(21) },
    ]);
  });

  it("says the engine's holds in words, keeping the fact a stale or missing hold names, and a playbook's own key with spaces", () => {
    for (const h of OPS_ENGINE_HOLDS) expect(FOLLOW_UP_ENGINE_HOLD_LABELS[h]).toBeTruthy();
    expect(runHoldText("stale_fact: position")).toBe("Data too old: position");
    expect(runHoldText("attempts_exhausted")).toBe("Ran out of attempts");
    expect(runHoldText("driver_limit")).toBe("Driver's daily limit reached");
    expect(runHoldText("at_yard")).toBe("at yard");
  });

  it("says a playbook's own hold in the words its declaration gives, and the engine's words still win for the engine's holds (ORC-C4)", () => {
    const labels = { counting: "Idling under 20 minutes", stale_fact: "never used" };
    expect(runHoldText("counting", labels)).toBe("Idling under 20 minutes");
    expect(runHoldText("at_yard", labels)).toBe("at yard");
    expect(runHoldText("stale_fact: position", labels)).toBe("Data too old: position");
  });
});
