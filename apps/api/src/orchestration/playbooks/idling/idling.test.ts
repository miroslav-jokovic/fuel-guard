import { describe, expect, it } from "vitest";
import { driverMessageCategory, type IdlingFacts } from "@silvicom/shared";
import { countingExecutors, DRIVER, ELGIN, gate, harness, ORG, STOP, T0, TRUCK, at } from "../../../testing/idlingWorld.js";
import { createOpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import type { AnyPlaybookRuntime, OpsRunRow } from "../../../modules/ops/index.js";
import { driverSendExecution } from "../executors.js";
import { IDLING_MAX_RUNS_PER_STOP, startIdlingRuns } from "./detector.js";
import { idlingMessageId, idlingRuntime } from "./runtime.js";

// ORC-P1 (OPERATIONS-ORCHESTRATOR-PLAN §8.3: "Parity: same decisions as IDLE-TEXTS on recorded days"). Each test
// drives one stop minute by minute through BOTH paths — IDLE-TEXTS' minute (its gate and its own record of texts)
// and the orchestrator (detector → runner → idling playbook, on its own record) — and compares the minutes and
// kinds of text each would send. The live week on staging/production is the same comparison on real stops. The
// stop, the runner and the store are testing/idlingWorld.ts's, shared with idlingComplete.test.ts (ORC-P2b).
//
// Parity reads the MESSAGE steps (`first`, `second`, `evening`): v3's call line (`call`) and SMS fallback
// (`<kind>_sms`) are decisions IDLE-TEXTS never made, so a parity query over v3's would-sends filters them out too.

describe("idling playbook (ORC-P1) — parity with IDLE-TEXTS, in Watch", () => {
  it("a plain stop: both would text at 20 and 60 minutes, and the run resolves when the engine goes off", async () => {
    const h = harness({ endsAt: 130 });
    await h.play(135);
    expect(h.idleTexts).toEqual([{ minute: 20, kind: "first" }, { minute: 60, kind: "second" }]);
    expect(h.wouldAct()).toEqual(h.idleTexts);
    expect(h.store.runs).toHaveLength(1);
    expect(h.store.runs[0]).toMatchObject({ state: "resolved", source_kind: "idle_episode", source_id: STOP, subject_id: TRUCK });
    // Watch opens nothing and sends nothing.
    expect(h.store.actions).toEqual([]);
  });

  it("at the truck's own pickup: the first hour is excused on both paths, then both text", async () => {
    const h = harness({ endsAt: 125, stops: [{ ...ELGIN, arrivedOrDueAt: at(0).toISOString(), leftOrEndsAt: null, arrivedNotDeparted: true }] });
    await h.play(130);
    expect(h.idleTexts.map((t) => t.kind)).toEqual(["first", "second"]);
    expect(h.idleTexts[0]!.minute).toBe(60);
    expect(h.wouldAct()).toEqual(h.idleTexts);
    // The hour at the dock was waited out on ONE run: the re-check holds spent no attempt (ORC-K3b), and the
    // unchanged hold was written once a heartbeat, not once a minute (D-ORC43, v3's `decisionFacts`).
    expect(h.store.runs).toHaveLength(1);
    expect(h.store.steps.filter((x) => x.holdReason === "at_stop")).toHaveLength(3);
  });

  it("a five-minute gap in the feed holds both paths, and neither ends the stop's watch", async () => {
    const h = harness({ endsAt: 90, gap: [16, 23] });
    await h.play(95);
    expect(h.idleTexts).toEqual([{ minute: 24, kind: "first" }, { minute: 64, kind: "second" }]);
    expect(h.wouldAct()).toEqual(h.idleTexts);
    expect(h.store.steps.some((x) => x.holdReason === "stale_position")).toBe(true);
    expect(h.store.runs).toHaveLength(1);
  });
});

describe("idling playbook v2 (ORC-P2) — our app first, then SMS, and every path inert in Watch", () => {
  const counting = countingExecutors;
  const capabilities = (h: ReturnType<typeof harness>) =>
    h.store.steps.filter((x) => x.kind === "act" && x.stepKey !== "call").map((x) => [x.stepKey, x.outcome, (x.detail as { capability?: string }).capability]);

  it.each([
    ["a live app", { hasLiveApp: true }, "messaging.message_driver"],
    ["no live app and an agreed number", { hasLiveApp: false, consent: "agreed" as const }, "messaging.text_driver"],
    ["a live app and a number that never agreed", { hasLiveApp: true, consent: "none" as const }, "messaging.message_driver"],
  ])("in Watch, a driver with %s would be messaged by %s — with every executor registered, none is called and nothing is opened", async (_why, who, capability) => {
    const x = counting();
    const h = harness({ endsAt: 130, ...who, executors: x.executors });
    await h.play(135);
    expect(capabilities(h)).toEqual([["first", "would_act", capability], ["second", "would_act", capability]]);
    expect(x.calls).toEqual([]);
    expect(h.store.actions).toEqual([]);
  });

  it("in Watch, a driver with no live app and no agreed number is held no_consent: no channel may reach them, so nothing is recorded as would-send", async () => {
    const x = counting();
    const h = harness({ endsAt: 90, hasLiveApp: false, consent: "none", executors: x.executors });
    await h.play(95);
    expect(capabilities(h)).toEqual([]);
    expect(h.store.steps.some((st) => st.holdReason === "no_consent")).toBe(true);
    expect(x.calls).toEqual([]);
    expect(h.store.actions).toEqual([]);
  });

  it("the app message drops the line's STOP keyword; the text keeps it", async () => {
    const app = harness({ endsAt: 30, hasLiveApp: true, mode: "act", pilot: [TRUCK], executors: counting().executors });
    await app.play(25);
    expect(app.store.actions[0]!.request).toMatchObject({ templateKey: "idling.app.first" });
    expect(String(app.store.actions[0]!.request.text)).not.toContain("STOP");
    const sms = harness({ endsAt: 30, mode: "act", pilot: [TRUCK], executors: counting().executors });
    await sms.play(25);
    expect(sms.store.actions[0]!.request).toMatchObject({ templateKey: "idling.text.first" });
    expect(String(sms.store.actions[0]!.request.text)).toContain("Reply STOP to end.");
  });

  it("only past Watch, and only for a pilot truck, does a message reach an executor: confirm prepares it, act sends it", async () => {
    const outside = counting();
    const notPilot = harness({ endsAt: 90, hasLiveApp: true, mode: "act", pilot: ["00000000-0000-4000-8000-00000000c999"], executors: outside.executors });
    await notPilot.play(95);
    expect(outside.calls).toEqual([]);
    expect(notPilot.store.actions).toEqual([]);

    const prepared = counting();
    const confirm = harness({ endsAt: 90, hasLiveApp: true, mode: "confirm", pilot: [TRUCK], executors: prepared.executors });
    await confirm.play(95);
    expect(prepared.calls).toEqual([]);
    expect(confirm.store.actions.map((a) => [a.capability, a.status])).toEqual([["messaging.message_driver", "pending"]]);

    const sent = counting();
    // Read at once, so no SMS fallback joins the app messages (idlingComplete.test.ts has the fallback).
    const act = harness({ endsAt: 90, hasLiveApp: true, appRead: true, mode: "act", pilot: [TRUCK], executors: sent.executors });
    await act.play(95);
    const messages = sent.calls.filter((c) => c.capability.startsWith("messaging."));
    expect(messages.map((c) => [c.capability, c.request.templateKey])).toEqual([["messaging.message_driver", "idling.app.first"], ["messaging.message_driver", "idling.app.second"]]);
  });
});

describe("driver message executors (ORC-P2, ORC-P2b) — lane M's outcome as the outbox's", () => {
  const WINDOW = "2026-12-02T15:00:00.000Z";
  it.each([
    [{ outcome: "sent", communicationId: "c1" }, { kind: "succeeded", result: { outcome: "sent", communicationId: "c1" } }],
    [{ outcome: "replayed", communicationId: "c1" }, { kind: "succeeded", result: { outcome: "replayed", communicationId: "c1" } }],
    [{ outcome: "uncertain", communicationId: null }, { kind: "unknown", error: "uncertain (communication not recorded)" }],
    [{ outcome: "refused", reason: "no_live_app", communicationId: null }, { kind: "failed", error: "refused: no_live_app" }],
    [{ outcome: "held", reason: "quiet_hours", communicationId: null }, { kind: "deferred", until: WINDOW, reason: "quiet_hours" }],
    [{ outcome: "opted_out", category: "idling", communicationId: null }, { kind: "held", reason: "opted_out" }],
  ] as const)("%j → %j (uncertain is never retried, D-ORC15; the window's 8 pm defers to its 9 am)", async (out, exec) => {
    let asked = 0;
    const windowEnd = async () => {
      asked += 1;
      return WINDOW;
    };
    expect(await driverSendExecution(out, windowEnd)).toEqual(exec);
    // The carrier's zone is read for a held send only.
    expect(asked).toBe(out.outcome === "held" ? 1 : 0);
  });
});

describe("idling verify-step volume (D-ORC43, ORC-K6b measurement; ORC-P2b)", () => {
  // The plan's ≤ 3,000 steps a day assumes an unchanged hold is written at most every 15 minutes. This replays
  // the pickup scenario's hour at the dock (84 claims of one run, v3's call line among them) and counts verify rows. Idling's facts carry the
  // clock (`gate.now`, `idleMinutes`, each sample's time), so hashed whole they change on every re-check and the
  // heartbeat cannot skip one. v3 declares `decisionFacts` without them (idlingRails.ts `idlingDecisionFacts`);
  // the first figure strips that declaration to show what it saves.
  const dock = { endsAt: 125, stops: [{ ...ELGIN, arrivedOrDueAt: at(0).toISOString(), leftOrEndsAt: null, arrivedNotDeparted: true }] };
  const verifies = (h: ReturnType<typeof harness>) => h.store.steps.filter((x) => x.kind === "verify").length;
  const withClock = (r: ReturnType<typeof idlingRuntime>): AnyPlaybookRuntime => ({ ...r, decisionFacts: undefined });

  it("an hour at the dock writes a verify row on every re-check while the facts carry the clock, and ten as built", async () => {
    const clocked = harness(dock, withClock);
    await clocked.play(130);
    const asBuilt = harness(dock);
    await asBuilt.play(130);
    expect(asBuilt.wouldAct()).toEqual(clocked.wouldAct()); // the same decisions either way
    expect({ claims: asBuilt.store.runs[0]!.attempts, withClock: verifies(clocked), asBuilt: verifies(asBuilt) }).toEqual({ claims: 84, withClock: 83, asBuilt: 10 });
  });
});

describe("idling detector (ORC-P1) — one run per stop", () => {
  const live = [{ episodeId: STOP, vehicleId: TRUCK, idleSince: T0.toISOString() }];

  it("starts one run per open stop, and joins it on every later minute", async () => {
    const store = createOpsMemoryStore(() => T0, ORG);
    expect(await startIdlingRuns(store, ORG, live)).toEqual({ started: 1 });
    expect(await startIdlingRuns(store, ORG, live)).toEqual({ started: 0 });
    expect(store.runs).toHaveLength(1);
  });

  it("starts nothing while the playbook is off for the org, or the platform switch is thrown", async () => {
    const store = createOpsMemoryStore(() => T0, ORG);
    store.switches.playbookMode = "off";
    expect(await startIdlingRuns(store, ORG, live)).toEqual({ started: 0 });
    store.switches.playbookMode = "watch";
    store.switches.globalDisabled = true;
    expect(await startIdlingRuns(store, ORG, live)).toEqual({ started: 0 });
  });

  it.each([
    ["ended on a stale fact", { state: "held", reason: "stale_fact: position" }, true],
    ["ended on a missing fact", { state: "held", reason: "missing_fact: position" }, true],
    ["cancelled by a switch", { state: "cancelled", reason: "kill_switch" }, true],
    ["failed on a read that threw", { state: "failed", reason: "boom" }, true],
    ["held because the driver replied STOP", { state: "held", reason: "stopped" }, false],
    ["held after its attempts (a person's turn)", { state: "held", reason: "attempts_exhausted" }, false],
    ["held on the driver's limit", { state: "held", reason: "driver_limit" }, false],
  ] as const)("a stop whose run %s is started again: %s", async (_why, ended, again) => {
    const store = createOpsMemoryStore(() => T0, ORG);
    store.addRun({ playbook_key: "idling", source_kind: "idle_episode", source_id: STOP, subject_id: TRUCK, state: ended.state });
    // The memory store keeps a reason only for a run the runner settled; this one is planted ended, so its reason
    // is supplied as the runner would have written it.
    const read = store.runsForSources.bind(store);
    store.runsForSources = async (...a) => (await read(...a)).map((r) => ({ ...r, reason: ended.reason }));
    expect((await startIdlingRuns(store, ORG, live)).started).toBe(again ? 1 : 0);
  });

  it(`stops restarting a stop after ${IDLING_MAX_RUNS_PER_STOP} runs, so a feed that keeps failing cannot churn runs`, async () => {
    const store = createOpsMemoryStore(() => T0, ORG);
    for (let i = 0; i < IDLING_MAX_RUNS_PER_STOP; i++) store.addRun({ playbook_key: "idling", source_kind: "idle_episode", source_id: STOP, state: "failed" });
    expect(await startIdlingRuns(store, ORG, live)).toEqual({ started: 0 });
  });
});

describe("idling runtime (ORC-P1)", () => {
  it("names each kind of text with one message id per run, the same on every replay", () => {
    const a = idlingMessageId("run-1", "first");
    expect(a).toBe(idlingMessageId("run-1", "first"));
    expect(a).not.toBe(idlingMessageId("run-1", "second"));
    expect(a).not.toBe(idlingMessageId("run-2", "first"));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("plans the message under a categorised template key, so a STOP to it opts the driver out of idling (D-ORC37)", async () => {
    const now = at(20);
    const g = gate({ endsAt: 90 }, now, [], []);
    const rt = idlingRuntime(async () => ({ carrier: "Silvicom", episodes: new Map(), sampledAt: new Map() }));
    const facts: IdlingFacts = {
      open: true, position: { sampledAt: g.episode.latest.sampledAt }, gate: g, driverId: DRIVER, hasLiveApp: false, carrier: "Silvicom", unitNumber: "765", idleMinutes: 20,
      samsaraVehicleId: "s765", optedOut: false, inShop: false, appMessage: null, called: false,
    };
    const [action] = rt.plan(facts, { id: "run-1" } as OpsRunRow);
    expect(action!.request).toMatchObject({ templateKey: "idling.text.first" });
    expect(driverMessageCategory(String(action!.request.templateKey))).toBe("idling");
    // A driver who opted out of idling is judged `stopped` by the facts (`gatherIdleFacts`): nothing is planned.
    expect(rt.plan({ ...facts, gate: { ...g, driver: { ...g.driver!, consent: "stopped" } } }, { id: "run-1" } as OpsRunRow)).toEqual([]);
  });
});
