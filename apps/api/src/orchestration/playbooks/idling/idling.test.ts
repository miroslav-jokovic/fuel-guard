import { describe, expect, it } from "vitest";
import { driverMessageCategory, idleTextDecision, type IdleTextFacts, type IdleTextKind, type IdlingFacts, type LoadStopFact, type OpsMode } from "@silvicom/shared";
import { createOpsMemoryStore, type OpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import { opsTick, type AnyPlaybookRuntime, type OpsActionExecutor, type OpsRunnerDeps } from "../../../modules/ops/index.js";
import { asExecution } from "../executors.js";
import { IDLING_MAX_RUNS_PER_STOP, startIdlingRuns } from "./detector.js";
import { idlingMessageId, idlingRuntime } from "./runtime.js";
import type { OpsRunRow } from "../../../modules/ops/index.js";
import { ownRecord, type IdlingWorld } from "./world.js";

// ORC-P1 (OPERATIONS-ORCHESTRATOR-PLAN §8.3: "Parity: same decisions as IDLE-TEXTS on recorded days"). Each test
// drives one stop minute by minute through BOTH paths — IDLE-TEXTS' minute (its gate and its own record of texts)
// and the orchestrator (detector → runner → idling playbook, on its own record) — and compares the minutes and
// kinds of text each would send. The live week on staging/production is the same comparison on real stops.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const TRUCK = "00000000-0000-4000-8000-00000000c765";
const STOP = "00000000-0000-4000-8000-0000000000e1";
const DRIVER = "00000000-0000-4000-8000-00000000d001";
/** 11:00 Chicago: the texting window (9–20) is open for the whole of every scenario. */
const T0 = new Date("2026-12-01T17:00:00Z");
const ELGIN = { lat: 42.0372, lng: -88.2812 };
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const minuteOf = (iso: string) => Math.round((Date.parse(iso) - T0.getTime()) / 60_000);

interface Scenario {
  /** The stop is open (IDLE-TEXTS opens it at 15 minutes of idle) until this minute. */
  endsAt: number;
  stops?: LoadStopFact[];
  /** The truck's newest sample is frozen through these minutes (a gap in the feed). */
  gap?: [number, number];
  /** ORC-P2: the driver's app checked in this week (D-ORC18). Default: no live app, an agreed number. */
  hasLiveApp?: boolean;
  consent?: "agreed" | "none" | "stopped";
  /** ORC-P2: the org's mode for the playbook, and its pilot. Default Watch, no pilot. */
  mode?: OpsMode;
  pilot?: string[];
  executors?: Record<string, OpsActionExecutor>;
}

function gate(s: Scenario, now: Date, textsSent: IdleTextFacts["episode"]["textsSent"], driverToday: string[]): IdleTextFacts {
  const m = (now.getTime() - T0.getTime()) / 60_000;
  const sampled = s.gap && m >= s.gap[0] && m <= s.gap[1] ? at(s.gap[0]) : new Date(now.getTime() - 12_000);
  return {
    now,
    episode: { idleSince: T0.toISOString(), startedAt: ELGIN, latest: { ...ELGIN, sampledAt: sampled.toISOString(), engineState: "Idle", speedMph: 0 }, textsSent, state: "IL" },
    hos: { dutyStatus: "on_duty", fetchedAt: new Date(now.getTime() - 60_000).toISOString(), samsaraDriverId: "s-d1", onThisTruck: true },
    incidentDriverId: null,
    stops: s.stops ?? [],
    yards: [],
    airTempF: 55,
    hasApu: false,
    ptoActive: false,
    driver: { phone: "+17085550123", consent: s.consent ?? "agreed", idleTextsToday: driverToday },
  };
}

function harness(s: Scenario, runtime: (r: ReturnType<typeof idlingRuntime>) => AnyPlaybookRuntime = (r) => r as AnyPlaybookRuntime) {
  let now = T0;
  const store: OpsMemoryStore = createOpsMemoryStore(() => now, ORG);
  store.switches.playbookMode = s.mode ?? "watch";
  store.switches.pilotVehicleIds = s.pilot ?? [];
  // The memory store reaches every vehicle (`pilotAll: true`); these scenarios name their pilot, as production does.
  store.switches.pilotAll = false;
  const open = (t: Date) => t.getTime() >= at(15).getTime() && t.getTime() < at(s.endsAt).getTime();
  const readWorld = async (_org: string, t: Date): Promise<IdlingWorld> => {
    const own = ownRecord(await store.recentActs(ORG, "idling", ["would_act", "acted"], new Date(t.getTime() - 86_400_000).toISOString()));
    const episodes = new Map<string, IdlingWorld["episodes"] extends Map<string, infer V> ? V : never>();
    if (open(t)) {
      const g = gate(s, t, own.byStop.get(STOP) ?? [], own.byDriver.get(DRIVER) ?? []);
      episodes.set(STOP, { vehicleId: TRUCK, gate: g, driverId: DRIVER, hasLiveApp: s.hasLiveApp ?? false, unitNumber: "765", idleMinutes: (t.getTime() - T0.getTime()) / 60_000 });
    }
    return { carrier: "Silvicom", episodes, sampledAt: new Map([[TRUCK, new Date(t.getTime() - 12_000).toISOString()]]) };
  };
  const deps: OpsRunnerDeps = {
    store,
    playbooks: new Map([["idling", runtime(idlingRuntime(readWorld))]]),
    executors: s.executors ?? {},
    audit: async () => true,
    dayStart: async () => "2026-12-01T06:00:00.000Z",
    worker: "runner-a",
    now: () => now,
  };
  /** IDLE-TEXTS in Watch, on its own record: what it would text, by minute. */
  const idleTexts: Array<{ minute: number; kind: IdleTextKind }> = [];
  const itSent: IdleTextFacts["episode"]["textsSent"] = [];

  async function play(untilMin: number) {
    for (let m = 15; m <= untilMin; m++) {
      now = at(m);
      if (open(now)) {
        const d = idleTextDecision(gate(s, now, itSent, itSent.map((x) => x.at)));
        if ("send" in d) {
          itSent.push({ kind: d.send, at: now.toISOString() });
          idleTexts.push({ minute: m, kind: d.send });
        }
      }
      await startIdlingRuns(store, ORG, open(now) ? [{ episodeId: STOP, vehicleId: TRUCK, idleSince: T0.toISOString() }] : []);
      await opsTick(deps, false);
      now = new Date(now.getTime() + 30_000);
      await opsTick(deps, false);
    }
  }
  const wouldAct = () =>
    store.steps.filter((x) => x.kind === "act" && x.outcome === "would_act").map((x) => ({ minute: minuteOf(x.createdAt), kind: x.stepKey as IdleTextKind }));
  return { store, play, idleTexts, wouldAct };
}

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
    // The hour at the dock was waited out on ONE run: the re-check holds spent no attempt (ORC-K3b).
    expect(h.store.runs).toHaveLength(1);
    expect(h.store.steps.filter((x) => x.holdReason === "at_stop").length).toBeGreaterThan(30);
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
  /** Executors that only count: in Watch the runner must never reach one. */
  function counting() {
    const calls: Array<{ capability: string; request: Record<string, unknown> }> = [];
    const make = (capability: string): OpsActionExecutor => ({
      execute: async (a) => {
        calls.push({ capability, request: a.request });
        return { kind: "succeeded", result: {} };
      },
    });
    return { calls, executors: { "messaging.message_driver": make("messaging.message_driver"), "messaging.text_driver": make("messaging.text_driver") } };
  }
  const capabilities = (h: ReturnType<typeof harness>) =>
    h.store.steps.filter((x) => x.kind === "act").map((x) => [x.stepKey, x.outcome, (x.detail as { capability?: string }).capability]);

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
    const act = harness({ endsAt: 90, hasLiveApp: true, mode: "act", pilot: [TRUCK], executors: sent.executors });
    await act.play(95);
    expect(sent.calls.map((c) => [c.capability, c.request.templateKey])).toEqual([["messaging.message_driver", "idling.app.first"], ["messaging.message_driver", "idling.app.second"]]);
  });
});

describe("driver message executors (ORC-P2) — lane M's outcome as the outbox's", () => {
  it.each([
    [{ outcome: "sent", communicationId: "c1" }, { kind: "succeeded", result: { outcome: "sent", communicationId: "c1" } }],
    [{ outcome: "replayed", communicationId: "c1" }, { kind: "succeeded", result: { outcome: "replayed", communicationId: "c1" } }],
    [{ outcome: "uncertain", communicationId: null }, { kind: "unknown", error: "uncertain (communication not recorded)" }],
    [{ outcome: "refused", reason: "no_live_app", communicationId: null }, { kind: "failed", error: "refused: no_live_app" }],
    [{ outcome: "held", reason: "quiet_hours", communicationId: null }, { kind: "failed", error: "held: quiet_hours" }],
    [{ outcome: "opted_out", category: "idling", communicationId: null }, { kind: "held", reason: "opted_out" }],
  ] as const)("%j → %j (uncertain is never retried, D-ORC15)", (out, exec) => {
    expect(asExecution(out)).toEqual(exec);
  });
});

describe("idling verify-step volume (D-ORC43, ORC-K6b measurement)", () => {
  // The plan's ≤ 3,000 steps a day assumes an unchanged hold is written at most every 15 minutes. This replays
  // the pickup scenario's hour at the dock (83 claims of one run) and counts verify rows. The idling facts carry
  // the clock (`gate.now`, `idleMinutes`, each sample's time), so their hash changes on every re-check and the
  // heartbeat cannot skip one: that is the first figure. The second hashes the facts without those fields — what
  // a `decisionFacts` on the idling runtime would do (runtime.ts, lane P's to write) — and is the saving it buys.
  const dock = { endsAt: 125, stops: [{ ...ELGIN, arrivedOrDueAt: at(0).toISOString(), leftOrEndsAt: null, arrivedNotDeparted: true }] };
  const verifies = (h: ReturnType<typeof harness>) => h.store.steps.filter((x) => x.kind === "verify").length;
  const withoutClock = (r: ReturnType<typeof idlingRuntime>): AnyPlaybookRuntime => ({
    ...r,
    decisionFacts: (f: IdlingFacts) => ({
      ...f,
      idleMinutes: null,
      position: null,
      gate: f.gate && { ...f.gate, now: null, episode: { ...f.gate.episode, latest: { ...f.gate.episode.latest, sampledAt: null } }, hos: f.gate.hos && { ...f.gate.hos, fetchedAt: null } },
    }),
  });

  it("an hour at the dock writes a verify row on every re-check while the facts carry the clock, and nine without it", async () => {
    const asBuilt = harness(dock);
    await asBuilt.play(130);
    const lean = harness(dock, withoutClock);
    await lean.play(130);
    expect(lean.wouldAct()).toEqual(asBuilt.wouldAct()); // the same decisions either way
    expect({ claims: asBuilt.store.runs[0]!.attempts, asBuilt: verifies(asBuilt), withoutClock: verifies(lean) }).toEqual({ claims: 83, asBuilt: 82, withoutClock: 9 });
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
    const facts = { open: true, position: { sampledAt: g.episode.latest.sampledAt }, gate: g, driverId: DRIVER, hasLiveApp: false, carrier: "Silvicom", unitNumber: "765", idleMinutes: 20 };
    const [text] = rt.plan(facts, { id: "run-1" } as OpsRunRow);
    expect(text!.request).toMatchObject({ templateKey: "idling.text.first" });
    const [app] = rt.plan({ ...facts, hasLiveApp: true }, { id: "run-1" } as OpsRunRow);
    expect(app!.request).toMatchObject({ templateKey: "idling.app.first" });
    for (const a of [text!, app!]) expect(driverMessageCategory(String(a.request.templateKey))).toBe("idling");
  });

  it("Q-ORC16: a driver who opted out of idling is messaged on neither channel; a number stopped for another category still gets the app", () => {
    const g = gate({ endsAt: 90 }, at(20), [], []);
    const rt = idlingRuntime(async () => ({ carrier: "Silvicom", episodes: new Map(), sampledAt: new Map() }));
    const facts = { open: true, position: { sampledAt: g.episode.latest.sampledAt }, gate: g, driverId: DRIVER, hasLiveApp: true, carrier: "Silvicom", unitNumber: "765", idleMinutes: 20 };
    const optedOut = { ...g, driver: { ...g.driver!, optedOut: true } };
    expect(rt.plan({ ...facts, gate: optedOut }, { id: "run-1" } as OpsRunRow)).toEqual([]);
    expect(rt.plan({ ...facts, gate: optedOut, hasLiveApp: false }, { id: "run-1" } as OpsRunRow)).toEqual([]);
    // The line's own STOP (after a training text, say) ends texting, not idle reminders in the app.
    const lineStopped = { ...g, driver: { ...g.driver!, consent: "stopped" as const } };
    expect(rt.plan({ ...facts, gate: lineStopped }, { id: "run-1" } as OpsRunRow).map((a) => a.capability)).toEqual(["messaging.message_driver"]);
    expect(rt.plan({ ...facts, gate: lineStopped, hasLiveApp: false }, { id: "run-1" } as OpsRunRow)).toEqual([]);
  });
});
