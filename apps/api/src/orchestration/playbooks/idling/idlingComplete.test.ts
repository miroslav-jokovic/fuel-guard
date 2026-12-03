import { describe, expect, it } from "vitest";
import { openCaseInputSchema } from "@silvicom/shared";
import { countingExecutors, harness, minuteOf, STOP, TRUCK } from "../../../testing/idlingWorld.js";
import type { OpsActionExecutor } from "../../../modules/ops/index.js";
import { idlingMessageId } from "./runtime.js";

// ORC-P2b (OPERATIONS-ORCHESTRATOR-PLAN §8.3b; D-IT12, D-ORC18, D-ORC33, D-ORC37, D-ORC40): idling v3's new paths —
// the call line through `followups.open_case`, the SMS fallback for an app message left unread, the harm check's
// facts, and lane M's `opted_out` — each driven through the real runner on testing/idlingWorld.ts's stop, and
// each shown inert in Watch: a would-act step on the record, nothing called, nothing opened.

const steps = (h: ReturnType<typeof harness>, key: (k: string) => boolean) =>
  h.store.steps.filter((x) => x.kind === "act" && key(x.stepKey)).map((x) => ({ stepKey: x.stepKey, outcome: x.outcome, minute: minuteOf(x.createdAt), capability: (x.detail as { capability?: string }).capability }));
const pilot = { mode: "act" as const, pilot: [TRUCK] };

describe("idling playbook v3 (ORC-P2b) — the call line", () => {
  it("inert in Watch: 30 minutes after the stop's first message the call line is a would-act step, once — no case is opened and no executor is called", async () => {
    const x = countingExecutors();
    const h = harness({ endsAt: 130, executors: x.executors });
    await h.play(135);
    expect(steps(h, (k) => k === "call")).toEqual([{ stepKey: "call", outcome: "would_act", minute: 50, capability: "followups.open_case" }]);
    expect(x.calls).toEqual([]);
    expect(h.store.actions).toEqual([]);
  });

  it("past Watch for a pilot truck it opens one case through followups.open_case, naming the truck, the stop and the run (D-IT12, D-ORC40)", async () => {
    const x = countingExecutors();
    const h = harness({ endsAt: 90, ...pilot, executors: x.executors });
    await h.play(95);
    const cases = x.calls.filter((c) => c.capability === "followups.open_case");
    expect(cases).toHaveLength(1);
    expect(openCaseInputSchema.parse(cases[0]!.request)).toEqual({
      playbookKey: "idling", engineCase: null, category: "idling", severity: "normal", subjectKind: "truck", subjectKey: "s765", subjectName: "765",
      source: { kind: "idle_episode", id: STOP }, runId: h.store.runs[0]!.id, at: "2026-12-01T17:00:00.000Z", windowDays: 1,
    });
    expect(steps(h, (k) => k === "call")).toEqual([{ stepKey: "call", outcome: "acted", minute: 50, capability: "followups.open_case" }]);
    // The second message still goes at 60: the call line's cycle never pushes a message back.
    expect(steps(h, (k) => k === "second").map((s) => s.minute)).toEqual([60]);
  });
});

describe("idling playbook v3 (ORC-P2b) — an unread app message falls back to SMS (D-ORC18)", () => {
  it("inert in Watch: nothing is posted to the app in Watch, so nothing is left unread and no SMS is planned", async () => {
    const x = countingExecutors();
    const h = harness({ endsAt: 130, hasLiveApp: true, executors: x.executors });
    await h.play(135);
    expect(steps(h, (k) => k.endsWith("_sms"))).toEqual([]);
    expect(x.calls).toEqual([]);
    expect(h.store.actions).toEqual([]);
  });

  it("past Watch, an app message unread for 15 minutes is texted once to the agreed number, under its own message id", async () => {
    const x = countingExecutors();
    const h = harness({ endsAt: 50, hasLiveApp: true, ...pilot, executors: x.executors });
    await h.play(55);
    const texts = x.calls.filter((c) => c.capability === "messaging.text_driver");
    expect(texts.map((c) => c.request)).toEqual([
      expect.objectContaining({ templateKey: "idling.text.first", messageId: idlingMessageId(h.store.runs[0]!.id, "first_sms"), text: expect.stringContaining("Reply STOP to end.") }),
    ]);
    expect(steps(h, (k) => k === "first_sms")).toEqual([{ stepKey: "first_sms", outcome: "acted", minute: 35, capability: "messaging.text_driver" }]);
  });

  it.each([
    ["the driver read it", { appRead: true }],
    ["the number never agreed", { consent: "none" as const }],
  ])("past Watch, no SMS follows an app message when %s", async (_why, over) => {
    const x = countingExecutors();
    const h = harness({ endsAt: 50, hasLiveApp: true, ...pilot, ...over, executors: x.executors });
    await h.play(55);
    expect(x.calls.filter((c) => c.capability === "messaging.text_driver")).toEqual([]);
    expect(x.calls.filter((c) => c.capability === "messaging.message_driver")).toHaveLength(1);
  });
});

describe("idling playbook v3 (ORC-P2b) — the rails", () => {
  it("every send past Watch hands the harm check the driver facts it read: none is unchecked, so promotion is not refused for want of one (D-ORC33)", async () => {
    const h = harness({ endsAt: 90, ...pilot, executors: countingExecutors().executors });
    await h.play(95);
    const checks = h.store.steps.filter((x) => x.stepKey.startsWith("harm_")).map((x) => [x.stepKey, (x.detail as { harm: { kinds: string[]; unchecked: string[] } }).harm]);
    expect(checks).toEqual([
      ["harm_first", { kinds: [], unchecked: [], actionId: expect.any(String) }],
      ["harm_call", { kinds: [], unchecked: [], actionId: expect.any(String) }],
      ["harm_second", { kinds: [], unchecked: [], actionId: expect.any(String) }],
    ]);
  });

  it("a send lane M answers `opted_out` is a recorded hold: the action is cancelled and the run ends held, never failed (D-ORC37)", async () => {
    const optedOut: OpsActionExecutor = { execute: async () => ({ kind: "held", reason: "opted_out" }) };
    const h = harness({ endsAt: 90, ...pilot, executors: { ...countingExecutors().executors, "messaging.text_driver": optedOut } });
    await h.play(30);
    expect(h.store.actions.map((a) => [a.capability, a.status])).toEqual([["messaging.text_driver", "cancelled"]]);
    expect(h.store.runs[0]!.state).toBe("held");
    expect(h.store.steps.some((x) => x.holdReason === "opted_out")).toBe(true);
  });
});
