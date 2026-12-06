import { describe, expect, it } from "vitest";
import { FOLLOW_UP_NEEDS_CALL_LABELS, needsCall } from "./followUpNeedsCall.js";
import { caseColour } from "./followUpCaseColour.js";
import type { OpsTimelineStep } from "./ops/runTimeline.js";

/**
 * ORC-C5b: a case whose automatic check cannot text the driver says "needs a person to call" (D-ORC56, D-ORC92), read
 * from the step records each path writes: the run held `opted_out` (runner.ts, `on`), a worker's action the harness
 * refused `no_consent`, and Shadow's `would_act` with the executor's `wouldStop` (D-ORC110).
 */
let n = 0;
const W = { round: null, tool: null, toolKind: null, factCount: null, heldBy: null, capability: null, decision: null, fallback: null };
function step(kind: OpsTimelineStep["kind"], outcome: OpsTimelineStep["outcome"], o: Partial<OpsTimelineStep> = {}): OpsTimelineStep {
  n += 1;
  return { id: `s${n}`, kind, outcome, holdReason: null, stepKey: `${kind}${n}`, attempt: 1, mode: "act", principal: "policy:idling", actionId: null, createdAt: "2026-12-04T15:00:00Z", detail: {}, worker: null, ...o };
}
const timeline = (steps: OpsTimelineStep[], run: { state: string; reason: string | null } = { state: "waiting", reason: null }) => ({ run, steps });

describe("needsCall — the check cannot text this driver", () => {
  it("is the run held on an opt-out (on): a call is needed now, in the engine's own words", () => {
    expect(needsCall(timeline([], { state: "held", reason: "opted_out" }))).toEqual({ reason: "opted_out", why: "Driver opted out of these messages", shadow: false });
  });

  it("is Shadow's would-be stop at the executor's door, said as 'would'", () => {
    const t = timeline([step("act", "would_act", { mode: "watch", detail: { capability: "messaging.notify_driver", wouldStop: "not_agreed" } })]);
    expect(needsCall(t)).toEqual({ reason: "not_agreed", why: FOLLOW_UP_NEEDS_CALL_LABELS.not_agreed, shadow: true });
  });

  it("reads a worker's text from its act step, as production records it: the tool step carries no mode, so it is never read", () => {
    // ORC-C5c, 2026-12-05: a worker's tool steps are written with mode null; consent is the executor's check (harness.ts).
    const tool = step("tool", "done", { mode: null, worker: { ...W, tool: "messaging_notify_driver", toolKind: "action", capability: "messaging.notify_driver" } });
    expect(needsCall(timeline([tool, step("act", "would_act", { mode: "watch", detail: { wouldStop: "stopped" } })]))).toMatchObject({ reason: "stopped", shadow: true });
    expect(needsCall(timeline([tool]))).toBeNull();
  });

  it("reads only the newest attempt: a driver texted since needs no call; a quiet-hours wait is not a consent stop", () => {
    const stopped = step("act", "would_act", { mode: "watch", detail: { wouldStop: "stopped" } });
    expect(needsCall(timeline([stopped, step("act", "acted")]))).toBeNull();
    expect(needsCall(timeline([stopped, step("act", "would_act", { detail: { wouldStop: "quiet_hours" } })]))).toBeNull();
    expect(needsCall(timeline([step("act", "would_act", { detail: {} })]))).toBeNull();
  });

  it("is nothing for a run that never tried to reach the driver", () => {
    expect(needsCall(timeline([step("detect", "done"), step("verify", "held", { holdReason: "counting" })]))).toBeNull();
  });
});

describe("the colour of a run held because the driver cannot be texted", () => {
  it("never reads a playbook's own hold named `stopped` as a STOP: only the engine's consent holds", () => {
    expect(needsCall(timeline([], { state: "held", reason: "stopped" }))).toBeNull();
  });

  const open = { status: "new" as const, outcome: null, severity: "normal" as const, dueAt: null, escalationLevel: 0, snoozed: false };
  it("is RED needs_call — confirmed, only the channel is missing; never GRAY", () => {
    for (const reason of ["opted_out", "no_consent"]) {
      expect(caseColour(open, { state: "held", outcome: null, recheckDueAt: null, stillPresent: null, reason }, Date.parse("2026-12-04T15:00:00Z"))).toEqual({ colour: "red", reason: "needs_call" });
    }
  });
});
