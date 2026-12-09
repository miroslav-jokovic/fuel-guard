import { describe, expect, it } from "vitest";
import type { OpsHarmFacts } from "@silvicom/shared";
import { DRIVER, T0, opsRunnerWorld as world } from "../../testing/opsRunnerWorld.js";
import { runOne } from "./runner.js";
import { opsExecutionOfDriverSend, type OpsSuppression } from "./runtime.js";
import { opsTick } from "./scheduler.js";

// ORC-K6 (OPERATIONS-ORCHESTRATOR-PLAN §4b, §8.3b): the engine rails around the runner's cycle — a deferral is
// not a failure (D-ORC38), a confirmed action is an act (D-ORC39), the engine's own cases (D-ORC40) and the one
// suppression asked before every driver-facing action (D-ORC35).

const APPROVER = "00000000-0000-4000-8000-0000000000b0";
const at = (min: number) => new Date(T0.getTime() + min * 60_000).toISOString();
const CASE = "followups.open_case";
const messageAndCase = [
  { stepKey: "message_driver", capability: "samsara.message_driver", request: {}, driverId: DRIVER },
  { stepKey: "open_case", capability: CASE, request: { category: "maintenance" }, driverId: null },
];

describe("D-ORC38 — a deferred action is not a failure", () => {
  it("quiet hours defer a send without spending an attempt: the action stays pending and the run waits for the window", async () => {
    const w = world({ maxDeferMin: 600 });
    const run = w.store.addRun();
    w.setNext(async () => ({ kind: "deferred", until: at(60), reason: "quiet_hours" }));
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.store.actions[0]).toMatchObject({ status: "pending", notBefore: at(60), events: ["mark_sent", "defer"] });
    expect(run.due_at).toBe(at(60));
    expect(w.store.steps.filter((s) => s.kind === "wait")).toEqual([]);
    expect(w.store.steps.filter((s) => s.stepKey === "harm_message_driver")).toEqual([]); // nothing went out, nothing judged

    w.setNext(null);
    w.advance(60);
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    // The same decision, sent once the window opened: the same cycle's key, the same action.
    expect(w.calls.map((c) => c.key)).toEqual([`run:${run.id}:message_driver:1`, `run:${run.id}:message_driver:1`]);
    expect(w.store.actions).toHaveLength(1);
    expect(w.store.actions[0]!.status).toBe("succeeded");
  });

  it("the gate is asked again before a deferred send: one that now holds cancels the action, never sends it", async () => {
    const w = world({ maxDeferMin: 600 });
    w.store.addRun();
    w.setNext(async () => ({ kind: "deferred", until: at(60), reason: "quiet_hours" }));
    await runOne(w.deps, await w.claim());
    w.facts.position.idle = false; // the engine went off during the night
    w.advance(60);
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    expect(w.calls).toHaveLength(1);
    expect(w.store.actions[0]).toMatchObject({ status: "cancelled", error: "cancelled: not_idle" });
    expect(w.audits.at(-1)).toMatchObject({ action: "ops.action.cancelled", meta: expect.objectContaining({ why: "not_idle" }) });
  });

  it("a deferral past maxDeferMin ends the action expired, and the run decides again on its next cycle", async () => {
    // No maxDeferMin declared: the bound is recheckAfterMin (15), so an hour's quiet hours is past it.
    const w = world();
    w.store.addRun();
    w.setNext(async () => ({ kind: "deferred", until: at(60), reason: "quiet_hours" }));
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.store.actions[0]).toMatchObject({ status: "expired", events: ["mark_sent", "expire"] });
    expect(w.audits.at(-1)).toMatchObject({ action: "ops.action.expired", meta: expect.objectContaining({ why: "quiet_hours" }) });
    expect(w.store.steps.filter((s) => s.kind === "wait")).toHaveLength(1);
  });

  it("an opted-out driver is a recorded hold, not a failed send: the action is cancelled and nothing is judged", async () => {
    const w = world();
    w.store.addRun();
    w.setNext(async () => ({ kind: "held", reason: "opted_out" }));
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    expect(w.store.actions[0]).toMatchObject({ status: "cancelled", events: ["mark_sent", "cancel"] });
    expect(w.store.steps.find((s) => s.stepKey === "held_message_driver")).toMatchObject({ kind: "verify", outcome: "held", holdReason: "opted_out" });
    expect(w.store.steps.filter((s) => s.stepKey === "harm_message_driver")).toEqual([]);
    expect(w.store.runs[0]!.state).toBe("held");
  });

  it("Samsara's \"not now\" on the read waits for its time: no attempt spent, nothing decided; any other error still fails", async () => {
    const limited = new Error("429");
    const w = world({ deferralOf: (e) => (e === limited ? { until: at(2), reason: "samsara_rate_limited" } : null) });
    w.runtime.gather = async () => {
      throw limited;
    };
    const run = w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(run.due_at).toBe(at(2));
    expect(w.store.steps).toEqual([expect.objectContaining({ kind: "verify", outcome: "held", holdReason: "deferred", detail: expect.objectContaining({ why: "samsara_rate_limited", recheckAt: at(2) }) })]);
    expect(w.gate).not.toHaveBeenCalled();

    w.runtime.gather = async () => {
      throw new Error("samsara read failed");
    };
    w.advance(2);
    await expect(runOne(w.deps, await w.claim())).rejects.toThrow("samsara read failed");
  });

  it("lane M's outcomes map onto the engine's: quiet hours defer to the window's end, an opt-out holds, a refusal fails", () => {
    expect(opsExecutionOfDriverSend({ outcome: "sent", communicationId: "c1" }, null)).toEqual({ kind: "succeeded", result: { outcome: "sent", communicationId: "c1" } });
    expect(opsExecutionOfDriverSend({ outcome: "held", reason: "quiet_hours", communicationId: null }, at(60))).toEqual({ kind: "deferred", until: at(60), reason: "quiet_hours" });
    expect(opsExecutionOfDriverSend({ outcome: "held", reason: "quiet_hours", communicationId: null }, null)).toEqual({ kind: "failed", error: "held: quiet_hours" });
    expect(opsExecutionOfDriverSend({ outcome: "opted_out", category: "idling", communicationId: null } as never, null)).toEqual({ kind: "held", reason: "opted_out" });
    expect(opsExecutionOfDriverSend({ outcome: "refused", reason: "no_phone", communicationId: null }, null)).toEqual({ kind: "failed", error: "refused: no_phone" });
    expect(opsExecutionOfDriverSend({ outcome: "uncertain", communicationId: null }, null).kind).toBe("unknown");
  });
});

describe("D-ORC39 — a confirmed action is an act", () => {
  it("every executor is told the playbook, its version and who approved", async () => {
    const w = world();
    w.store.addRun({ subject_id: "a" });
    await runOne(w.deps, await w.claim());
    expect(w.calls[0]).toMatchObject({ principal: "policy:test_playbook@1", approvedBy: null });
    expect(w.store.actions[0]!.principal).toBe("policy:test_playbook"); // the row keeps 0691's shape; the run has the version

    w.store.switches.playbookMode = "confirm";
    w.store.addRun({ subject_id: "b" });
    expect(await runOne(w.deps, await w.claim())).toBe("awaiting_confirm");
    w.store.actions[1]!.approvedBy = APPROVER;
    Object.assign(w.store.runs[1]!, { state: "scheduled", due_at: T0.toISOString() });
    await runOne(w.deps, await w.claim());
    expect(w.calls[1]).toMatchObject({ principal: "policy:test_playbook@1", approvedBy: APPROVER });
  });

  it("a confirmed action writes its own acted step naming who approved it, under the decision's key", async () => {
    const w = world();
    w.store.switches.playbookMode = "confirm";
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    w.store.actions[0]!.approvedBy = APPROVER;
    Object.assign(w.store.runs[0]!, { state: "scheduled", due_at: T0.toISOString() });
    await runOne(w.deps, await w.claim());
    expect(w.store.steps.find((s) => s.stepKey === "confirmed_message_driver")).toMatchObject({
      kind: "act", outcome: "acted", actionId: w.store.actions[0]!.id, detail: expect.objectContaining({ approvedBy: APPROVER, decisionStepKey: "message_driver" }),
    });
    // Spacing reads it as the decision's own act (recentActs), so a playbook asking "when did I last message?" finds it.
    const acts = await w.store.recentActs(w.store.runs[0]!.org_id, "test_playbook", ["acted"], "2026-12-03T06:00:00.000Z");
    expect(acts.map((a) => a.stepKey)).toEqual(["message_driver"]);
  });

  it("confirm can never prepare past a limit: actions waiting for a person count, approved or not", async () => {
    const w = world();
    w.store.switches.playbookMode = "confirm";
    for (let i = 0; i < 3; i++) w.store.addRun({ subject_id: `truck-${i}` });
    const verdicts = [];
    for (let i = 0; i < 3; i++) verdicts.push(await runOne(w.deps, await w.claim()));
    expect(verdicts).toEqual(["awaiting_confirm", "awaiting_confirm", "held"]);
    expect(w.store.steps.find((s) => s.kind === "act" && s.outcome === "held")!.holdReason).toBe("driver_limit");
    // …and approving both prepared actions still sends both: each approval is counted once, not twice.
    for (const i of [0, 1]) {
      w.store.actions[i]!.approvedBy = APPROVER;
      Object.assign(w.store.runs[i]!, { state: "scheduled", due_at: T0.toISOString() });
    }
    await runOne(w.deps, await w.claim());
    await runOne(w.deps, await w.claim());
    expect(w.calls.filter((c) => c.capability === "samsara.message_driver")).toHaveLength(2);
  });

  it("an action that asks no person runs in confirm without waiting: an office case is the person's checkpoint", async () => {
    const w = world({ plan: [messageAndCase[1]!] });
    w.store.switches.playbookMode = "confirm";
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls.map((c) => c.capability)).toEqual([CASE]);
  });

  it("a mode lowered to watch while an approved action waited cancels it rather than sending it", async () => {
    const w = world();
    w.store.switches.playbookMode = "confirm";
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    w.store.actions[0]!.approvedBy = APPROVER;
    w.store.switches.playbookMode = "watch";
    Object.assign(w.store.runs[0]!, { state: "scheduled", due_at: T0.toISOString() });
    await runOne(w.deps, await w.claim());
    expect(w.calls).toEqual([]);
    expect(w.store.actions[0]!.status).toBe("cancelled");
  });
});

describe("D-ORC35 — one suppression, asked before every driver-facing action", () => {
  it("a truck in the shop or a driver at the wheel holds the driver's message, re-asked in 15 minutes, while the office case still opens", async () => {
    let answer: OpsSuppression | null = { hold: "in_shop", detail: { until: "2026-12-05" } };
    const asked: Array<{ vehicleId: string | null; driverId: string | null }> = [];
    const w = world({ plan: messageAndCase, suppression: async (_org, subject) => (asked.push(subject), answer) });
    const run = w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls.map((c) => c.capability)).toEqual([CASE]);
    expect(asked).toEqual([{ vehicleId: run.vehicle_id, driverId: DRIVER, dutyUsed: null }]); // asked once, for the driver-facing action only
    expect(w.store.steps.find((s) => s.kind === "verify")).toMatchObject({ outcome: "held", holdReason: "in_shop", detail: expect.objectContaining({ recheckAt: at(15), until: "2026-12-05" }) });
    expect(run.due_at).toBe(at(15));
    expect(w.store.steps.filter((s) => s.kind === "wait")).toEqual([]);

    answer = { hold: "driving" };
    w.advance(15);
    await runOne(w.deps, await w.claim());
    expect(w.store.steps.filter((s) => s.stepKey === "verify").map((s) => s.holdReason)).toEqual(["in_shop", "driving"]);

    answer = null;
    w.advance(15);
    await runOne(w.deps, await w.claim());
    // The same cycle: the message goes out under the decision's first key; the case is not opened twice.
    expect(w.calls.map((c) => c.key)).toEqual([`run:${run.id}:open_case:1`, `run:${run.id}:message_driver:1`]);
  });

  it("a suppression that outlasts maxDeferMin expires the confirmed action it was holding", async () => {
    const w = world({ maxDeferMin: 20, suppression: async () => (w.store.actions[0]?.approvedBy ? { hold: "inactive" } : null) });
    w.store.switches.playbookMode = "confirm";
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    w.store.actions[0]!.approvedBy = APPROVER;
    Object.assign(w.store.runs[0]!, { state: "scheduled", due_at: T0.toISOString() });
    await runOne(w.deps, await w.claim()); // deferred to +15, inside 20
    expect(w.store.actions[0]!.status).toBe("pending");
    w.advance(15);
    await runOne(w.deps, await w.claim()); // +30 from the first deferral: past 20
    expect(w.store.actions[0]!.status).toBe("expired");
    expect(w.calls).toEqual([]);
  });
});

describe("D-ORC40 — the engine's own cases", () => {
  it("a breached limit holds and opens one limit_breach case about the playbook, in every mode but off", async () => {
    const w = world();
    w.store.switches.limits = { perOrgPerDay: 1 };
    w.store.addRun({ subject_id: "a" });
    w.store.addRun({ subject_id: "b" });
    await runOne(w.deps, await w.claim());
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    const asked = w.calls.filter((c) => c.capability === CASE);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.request).toMatchObject({ engineCase: "limit_breach", category: "maintenance", severity: "high", subjectKind: "connector", subjectKey: "test_playbook", playbookKey: "test_playbook" });
    expect(w.store.steps.find((s) => s.stepKey === "case_limit_breach")).toMatchObject({ kind: "case", outcome: "acted" });
    // Clean on purpose: a case reaches no driver, and an unchecked "send" would refuse every promotion (0703).
    expect(w.store.steps.find((s) => s.stepKey === "harm_case_limit_breach")).toMatchObject({ outcome: "done" });

    w.store.switches.playbookMode = "off";
    w.store.addRun({ subject_id: "c" });
    await runOne(w.deps, await w.claim());
    expect(w.calls.filter((c) => c.capability === CASE)).toHaveLength(1);
  });

  it("a harmful send gets one urgent case from the tick's sweep — breaker_tripped when it lowered the playbook — and the next sweep opens none", async () => {
    const harmful: OpsHarmFacts = { optedOut: false, outsideWindow: true, driving: false, hosDriverId: DRIVER, inShop: false };
    const w = world({ harmFacts: harmful });
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    expect(w.store.breakerTrips).toHaveLength(1);
    expect((await opsTick(w.deps, false)).harmCases).toBe(1);
    const asked = w.calls.filter((c) => c.capability === CASE);
    expect(asked.map((c) => c.request)).toEqual([expect.objectContaining({ engineCase: "breaker_tripped", severity: "urgent", subjectKey: "test_playbook" })]);
    expect((await opsTick(w.deps, false)).harmCases).toBe(0);
    expect(w.calls.filter((c) => c.capability === CASE)).toHaveLength(1);
  });

  it("a reviewer's flag on a send the breaker did not trip for is a harmful_send case", async () => {
    const w = world();
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    w.store.harmFlags.push({ actionId: w.store.actions[0]!.id, kinds: ["wrong_content"], at: T0.toISOString() });
    expect((await opsTick(w.deps, false)).harmCases).toBe(1);
    expect(w.calls.at(-1)!.request).toMatchObject({ engineCase: "harmful_send", severity: "urgent" });
  });
});
