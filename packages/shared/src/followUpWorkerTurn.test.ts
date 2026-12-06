import { describe, expect, it } from "vitest";
import { actionWords, splitTurns, workerProblem, workerTurns } from "./followUpWorkerTurn.js";
import { OPS_HARNESS_WORDS } from "./ops/worker.js";
import { opsTimelineStepSchema, timelineWorker, type OpsTimelineStep } from "./ops/runTimeline.js";

/**
 * ORC-C5: the AI worker's turns read in words on the desk. Each step's `detail` below is the shape
 * `modules/ops/turn/runTurn.ts` writes (`rec(...)`: `{ playbook, round }`, `{ tool, kind, factIds }`,
 * `{ tool, kind, input, held, why }`, `{ tool, kind, input, capability }`, `{ decision }`, `{ reason, why, acted }`),
 * cut by the reader's `timelineWorker` exactly as `readRunTimeline` cuts it.
 */
let n = 0;
function step(kind: OpsTimelineStep["kind"], outcome: OpsTimelineStep["outcome"], detail: Record<string, unknown>, at = "2026-12-04T15:00:00Z"): OpsTimelineStep {
  n += 1;
  return { id: `s${n}`, kind, outcome, holdReason: null, stepKey: `${kind}_${n}`, attempt: 1, mode: "watch", principal: "policy:idling", actionId: null, createdAt: at, detail: {}, worker: timelineWorker(kind, { playbook: "idling", ...detail }) };
}
const read = (tool: string, at?: string) => step("tool", "done", { tool, kind: "read", factIds: [`${tool}#1`, `${tool}#2`] }, at);

describe("timelineWorker — what the reader lets through from a worker step", () => {
  it("keeps the tool, how many facts, the refusal's check and the capability; never the model's input or a fact id", () => {
    const w = timelineWorker("tool", { playbook: "idling", tool: "messaging_notify_driver", kind: "action", input: { text: "Hi Angel, please shut down" }, held: "quiet_hours", why: "…" });
    expect(w).toMatchObject({ tool: "messaging_notify_driver", toolKind: "action", heldBy: "quiet_hours", capability: null });
    expect(JSON.stringify(w)).not.toContain("shut down");
    expect(JSON.stringify(timelineWorker("tool", { tool: "vehicle_now", kind: "read", factIds: ["v#1"] }))).not.toContain("v#1");
  });

  it("parses the decision against the decide schema, and drops one it does not recognise", () => {
    expect(timelineWorker("decide", { decision: { outcome: "escalate", reason: "No answer for 30 minutes", summary: "Still idling at the shipper" } })?.decision).toEqual({ outcome: "escalate", reason: "No answer for 30 minutes", summary: "Still idling at the shipper" });
    expect(timelineWorker("decide", { decision: { outcome: "shrug" } })?.decision).toBeNull();
  });

  it("is null for the engine's own kinds, and the wire contract defaults it for an older payload", () => {
    expect(timelineWorker("verify", { capability: "x" })).toBeNull();
    const old = { id: "s", kind: "verify", outcome: "done", holdReason: null, stepKey: "v", attempt: 1, mode: null, principal: null, actionId: null, createdAt: "2026-12-04T15:00:00Z", detail: {} };
    expect(opsTimelineStepSchema.parse(old).worker).toBeNull();
  });
});

describe("workerTurns — one turn in words (ORC-C5)", () => {
  it("says what it looked at (adjacent reads folded), what it did, and what it decided in its own words", () => {
    const steps = [
      step("turn", "done", { round: 1 }),
      read("vehicle_now"),
      read("driver_on_truck"),
      read("weather_at_truck"),
      step("tool", "done", { tool: "messaging_notify_driver", kind: "action", input: { text: "…" }, capability: "messaging.notify_driver" }),
      // runTurn calls the runner's act mid-turn, so its step lands inside the turn (here in Shadow).
      step("act", "would_act", { capability: "messaging.notify_driver" }),
      step("turn", "done", { round: 2 }),
      step("decide", "done", { decision: { outcome: "waiting", minutes: 15, summary: "Messaged the driver; checking again shortly." } }),
    ];
    expect(workerTurns(steps)).toEqual([
      {
        at: "2026-12-04T15:00:00Z",
        ended: "decided",
        lines: ["Looked at: vehicle now, driver on truck, weather at truck", "Would have: notify driver — nothing sent (watch only)", "Decided: wait and check again — “Messaged the driver; checking again shortly.”"],
      },
    ]);
  });

  it("says an action by what its act step recorded, as production's first worker turns wrote it (ORC-C5c)", () => {
    // 2026-12-05, production run of Truck 675: tool step (mode null), then the runner's act step with Shadow's wouldStop.
    const turn = (act: OpsTimelineStep) => workerTurns([
      step("turn", "done", { round: 1 }),
      { ...step("tool", "done", { tool: "messaging_notify_driver", kind: "action", input: { text: "…" }, capability: "messaging.notify_driver" }), mode: null },
      act,
      step("decide", "done", { decision: { outcome: "waiting", minutes: 30, summary: "Asked the driver to shut down." } }),
    ])[0]!.lines[0];
    const act = (outcome: OpsTimelineStep["outcome"], o: Partial<OpsTimelineStep> = {}) => ({ ...step("act", outcome, {}), worker: null, ...o });
    expect(turn(act("would_act", { detail: { capability: "messaging.notify_driver", wouldStop: "no_executor" } }))).toBe("Would have: notify driver — but it would have been stopped: Nothing can send this yet");
    expect(turn(act("would_act", { detail: { wouldStop: "quiet_hours" } }))).toBe("Would have: notify driver — but it would have been stopped: Outside texting hours where the truck is");
    expect(turn(act("acted", { mode: "act" }))).toBe("Did: notify driver");
    expect(turn(act("held", { mode: "act", holdReason: "driver_limit" }))).toBe("Tried to: notify driver — held: Driver's daily limit reached");
  });

  it("says an action the harness refused with the check's own words (D-ORC51)", () => {
    const [t] = workerTurns([step("turn", "done", { round: 1 }), step("tool", "held", { tool: "messaging_notify_driver", kind: "action", input: {}, held: "driving", why: "x" })]);
    expect(t!.lines).toEqual([`Wanted to: notify driver — not allowed: ${OPS_HARNESS_WORDS.driving}`]);
    expect(t!.ended).toBe("open");
  });

  it("names a legit close by the playbook's own label and an escalation by its reason", () => {
    const labels = { stated_mechanical_reason: "Engine needed for a stated mechanical reason" };
    const legit = workerTurns([step("decide", "done", { decision: { outcome: "legit", reason: "stated_mechanical_reason", factIds: ["r#1"], summary: "Driver says the APU is down." } })], labels);
    expect(legit[0]!.lines).toEqual(["Decided: no action needed (Engine needed for a stated mechanical reason) — “Driver says the APU is down.”"]);
    const esc = workerTurns([step("decide", "done", { decision: { outcome: "escalate", reason: "No reply 30 minutes after the text", summary: "Still idling at the shipper." } })]);
    expect(esc[0]!.lines).toEqual(["Decided: hand it to a person — “Still idling at the shipper.”", "Why a person: “No reply 30 minutes after the text”"]);
  });

  it("says a fallback plainly, and that a turn which had acted waits rather than act twice (D-ORC54)", () => {
    expect(workerTurns([step("turn", "done", { round: 1 }), step("fallback", "done", { reason: "api_error", why: "529 overloaded", acted: false })])[0]).toMatchObject({ ended: "fell_back", lines: ["The AI service did not answer; the standard rule decided instead."] });
    expect(workerTurns([step("fallback", "done", { reason: "deadline", acted: true })])[0]!.lines[0]).toBe("The AI ran out of time after it had acted; it checks again later rather than act twice.");
    expect(JSON.stringify(workerTurns([step("fallback", "done", { reason: "api_error", why: "529 overloaded", acted: false })]))).not.toContain("529");
  });

  it("splits the run where each turn starts and ends, keeping engine steps inside a turn and outside an unfinished one", () => {
    const steps = [
      step("detect", "done", {}),
      step("turn", "done", { round: 1 }),
      step("tool", "done", { tool: "messaging_notify_driver", kind: "action", capability: "messaging.notify_driver" }),
      step("act", "acted", {}),
      step("decide", "done", { decision: { outcome: "waiting", minutes: 15, summary: "Texted." } }),
      step("wait", "done", {}),
      step("turn", "done", { round: 1 }), // a turn that never ended (crash) …
      step("recheck", "done", {}), // … so the engine's next step is not inside it
      step("turn", "done", { round: 1 }),
      step("fallback", "done", { reason: "budget", acted: false }),
    ];
    expect(splitTurns(steps)).toEqual([
      { from: 0, to: 1, turn: false },
      { from: 1, to: 5, turn: true },
      { from: 5, to: 6, turn: false },
      { from: 6, to: 7, turn: true },
      { from: 7, to: 8, turn: false },
      { from: 8, to: 10, turn: true },
    ]);
  });

  it("starts a new turn after one ended, each at its own time", () => {
    const turns = workerTurns([
      step("decide", "done", { decision: { outcome: "waiting", minutes: 15, summary: "First look." } }, "2026-12-04T15:00:00Z"),
      step("turn", "done", { round: 1 }, "2026-12-04T15:15:00Z"),
      read("vehicle_now", "2026-12-04T15:15:01Z"),
      step("decide", "done", { decision: { outcome: "resolved", factIds: ["vehicle_now#1"], summary: "Engine is off." } }, "2026-12-04T15:15:02Z"),
    ]);
    expect(turns.map((t) => [t.at, t.lines.at(-1)])).toEqual([
      ["2026-12-04T15:00:00Z", "Decided: wait and check again — “First look.”"],
      ["2026-12-04T15:15:00Z", "Decided: fixed — “Engine is off.”"],
    ]);
  });

  it("finds an action's words through the capability registry, from the capability or the tool's wire name", () => {
    expect(actionWords("messaging.notify_driver")).toBe("notify driver");
    expect(actionWords("messaging_notify_driver")).toBe("notify driver");
    expect(actionWords("followups_open_case")).toBe("open case");
  });
});

describe("workerProblem — the problem a worker handed to a person, with its words", () => {
  it("is the newest escalate decision: who, why, what it saw", () => {
    const steps = [
      step("decide", "done", { decision: { outcome: "waiting", minutes: 15, summary: "Texted." } }),
      step("decide", "done", { decision: { outcome: "escalate", reason: "No reply 30 minutes after the text", summary: "Still idling at the shipper." } }, "2026-12-04T15:31:00Z"),
    ];
    expect(workerProblem(steps)).toEqual({ by: "Automatic check · idling", words: "No reply 30 minutes after the text", summary: "Still idling at the shipper.", at: "2026-12-04T15:31:00Z" });
  });

  it("is null when no worker escalated the run", () => {
    expect(workerProblem([step("decide", "done", { decision: { outcome: "resolved", factIds: ["v#1"], summary: "Off." } })])).toBeNull();
  });
});
