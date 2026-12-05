import { describe, expect, it } from "vitest";
import { FOLLOW_UP_WAKE_LABELS, FOLLOW_UP_WOULD_STOP_LABELS, runStepText, wouldStopText } from "./followUpRunStepText.js";
import { groupRunSteps } from "./followUpCaseDetail.js";

/** ORC-C5c: Shadow's record reads as `on`'s would have (D-ORC110) — production's first Shadow texts carried `no_executor`. */
describe("a Shadow action the executor would have stopped", () => {
  it("says it would have been stopped, and why, instead of 'would have acted'", () => {
    expect(runStepText({ kind: "act", outcome: "would_act", holdReason: null, wouldStop: "no_executor" })).toBe("Acted · would have been stopped (watch only, nothing sent): Nothing can send this yet");
    expect(runStepText({ kind: "act", outcome: "would_act", holdReason: null, wouldStop: null })).toBe("Acted · would have acted (watch only, nothing sent)");
    expect(runStepText({ kind: "verify", outcome: "held", holdReason: "stale_fact: position" })).toBe("Checked · held: Data too old: position");
  });

  it("words every executor code, reusing the needs-call words, and an unknown code as itself", () => {
    expect(wouldStopText("not_agreed")).toBe("The driver has not agreed to texts at this number");
    expect(wouldStopText("some_new_door")).toBe("some new door");
    expect(wouldStopText(null)).toBeNull();
    for (const words of Object.values(FOLLOW_UP_WOULD_STOP_LABELS)) expect(words).not.toMatch(/_|\.$/);
  });

  it("keeps two different would-be refusals as two rows, and folds the same one", () => {
    const at = "2026-12-05T03:00:00Z";
    const s = (wouldStop?: string) => ({ kind: "act" as const, outcome: "would_act" as const, holdReason: null, createdAt: at, detail: wouldStop ? { wouldStop } : {} });
    expect(groupRunSteps([s("no_executor"), s("no_executor"), s("quiet_hours"), s()]).map((g) => [g.wouldStop, g.count])).toEqual([["no_executor", 2], ["quiet_hours", 1], [null, 1]]);
  });
});

describe("a run a driver's reply woke early (ORC-W2)", () => {
  it("says the driver replied, instead of 'Rechecked · done', and never folds two wakes into one row", () => {
    expect(runStepText({ kind: "recheck", outcome: "done", holdReason: null, woke: "replied" })).toBe(FOLLOW_UP_WAKE_LABELS.replied);
    expect(runStepText({ kind: "recheck", outcome: "done", holdReason: null })).toBe("Rechecked · done");
    const wake = { kind: "recheck" as const, outcome: "done" as const, holdReason: null, createdAt: "2026-12-05T03:00:00Z", detail: { woke: "replied" } };
    expect(groupRunSteps([wake, wake]).map((g) => g.count)).toEqual([1, 1]);
  });
});
