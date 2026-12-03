// The idling playbook's test world (ORC-P1, lifted out of
// apps/api/src/orchestration/playbooks/idling/idling.test.ts by ORC-P2b so the v3 tests in
// apps/api/src/orchestration/playbooks/idling/idlingComplete.test.ts drive the SAME stop, runner and memory store as
// the parity and volume tests). One truck,
// one driver, one stop idling from T0; each minute IDLE-TEXTS' gate (on its own record) and the orchestrator
// (detector → runner → idling playbook, on its own record) both look at it.
//
// The world reader stands in for `idlingWorldReader` (world.ts) and builds the episode from the playbook's own
// record exactly as it does — `ownRecord`, `newestAppMessage` — so the record-keeping is the production code's.
// What stands in for the database: lane M's `messageReadState` (an app message the runner ACTED on is posted,
// read or not as the scenario says; a Watch would-send never is), the opt-out, the shop and the case's subject.
import { idleTextDecision, type IdleTextFacts, type IdleTextKind, type LoadStopFact, type OpsMode } from "@silvicom/shared";
import { opsTick, type AnyPlaybookRuntime, type OpsActionExecutor, type OpsRunnerDeps } from "../modules/ops/index.js";
import { startIdlingRuns } from "../orchestration/playbooks/idling/detector.js";
import { idlingMessageId, idlingRuntime } from "../orchestration/playbooks/idling/runtime.js";
import { newestAppMessage, ownRecord, type IdlingEpisodeView, type IdlingWorld } from "../orchestration/playbooks/idling/world.js";
import { createOpsMemoryStore, type OpsMemoryStore } from "./opsMemoryStore.js";

export const ORG = "00000000-0000-4000-8000-0000000000a1";
export const TRUCK = "00000000-0000-4000-8000-00000000c765";
export const STOP = "00000000-0000-4000-8000-0000000000e1";
export const DRIVER = "00000000-0000-4000-8000-00000000d001";
/** 11:00 Chicago: the texting window (9–20) is open for the whole of every scenario. */
export const T0 = new Date("2026-12-01T17:00:00Z");
export const ELGIN = { lat: 42.0372, lng: -88.2812 };
export const at = (min: number) => new Date(T0.getTime() + min * 60_000);
export const minuteOf = (iso: string) => Math.round((Date.parse(iso) - T0.getTime()) / 60_000);
const KINDS: readonly string[] = ["first", "second", "evening"] satisfies IdleTextKind[];

export interface Scenario {
  /** The stop is open (IDLE-TEXTS opens it at 15 minutes of idle) until this minute. */
  endsAt: number;
  stops?: LoadStopFact[];
  /** The truck's newest sample is frozen through these minutes (a gap in the feed). */
  gap?: [number, number];
  /** ORC-P2: the driver's app is live (D-ORC18). Default: no live app, an agreed number. */
  hasLiveApp?: boolean;
  consent?: "agreed" | "none" | "stopped";
  /** ORC-P2: the org's mode for the playbook, and its pilot. Default Watch, no pilot. */
  mode?: OpsMode;
  pilot?: string[];
  executors?: Record<string, OpsActionExecutor>;
  /** ORC-P2b: whether the driver read the app messages the runner posted. Default unread. */
  appRead?: boolean;
  /** ORC-P2b: the driver's `idling` opt-out and the truck's shop line, as the world read them. */
  optedOut?: boolean;
  inShop?: boolean;
}

export function gate(s: Scenario, now: Date, textsSent: IdleTextFacts["episode"]["textsSent"], driverToday: string[]): IdleTextFacts {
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

export function harness(s: Scenario, runtime: (r: ReturnType<typeof idlingRuntime>) => AnyPlaybookRuntime = (r) => r as AnyPlaybookRuntime) {
  let now = T0;
  const store: OpsMemoryStore = createOpsMemoryStore(() => now, ORG);
  store.switches.playbookMode = s.mode ?? "watch";
  store.switches.pilotVehicleIds = s.pilot ?? [];
  // An empty pilot list is nobody (D-ORC34, ORC-K5): a scenario reaches a driver only through its own pilot.
  store.switches.pilotAll = false;
  const open = (t: Date) => t.getTime() >= at(15).getTime() && t.getTime() < at(s.endsAt).getTime();
  const readWorld = async (_org: string, t: Date): Promise<IdlingWorld> => {
    const since = new Date(t.getTime() - 86_400_000).toISOString();
    const own = ownRecord(await store.recentActs(ORG, "idling", ["would_act", "acted"], since));
    const episodes = new Map<string, IdlingEpisodeView>();
    if (open(t)) {
      const steps = own.steps.get(STOP) ?? [];
      // Lane M's read state: only a message the runner really posted to the app is known to it.
      const posted = s.hasLiveApp ? (ownRecord(await store.recentActs(ORG, "idling", ["acted"], since)).steps.get(STOP) ?? []) : [];
      const read = new Map(posted.filter((x) => KINDS.includes(x.stepKey)).map((x) => [idlingMessageId(x.runId, x.stepKey), { postedAt: x.at, read: s.appRead ?? false }]));
      episodes.set(STOP, {
        vehicleId: TRUCK,
        gate: gate(s, t, own.byStop.get(STOP) ?? [], own.byDriver.get(DRIVER) ?? []),
        driverId: DRIVER,
        hasLiveApp: s.hasLiveApp ?? false,
        unitNumber: "765",
        idleMinutes: (t.getTime() - T0.getTime()) / 60_000,
        samsaraVehicleId: "s765",
        optedOut: s.optedOut ?? false,
        inShop: s.inShop ?? false,
        appMessage: newestAppMessage(steps, read),
        called: steps.some((x) => x.stepKey === "call"),
      });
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
  /** The playbook's would-sends, as the parity query reads them: the MESSAGE steps only (v3 adds `call`, `<kind>_sms`). */
  const wouldAct = () =>
    store.steps.filter((x) => x.kind === "act" && x.outcome === "would_act" && KINDS.includes(x.stepKey)).map((x) => ({ minute: minuteOf(x.createdAt), kind: x.stepKey as IdleTextKind }));
  return { store, play, idleTexts, wouldAct };
}

/** Executors that only count: in Watch the runner must never reach one. */
export function countingExecutors() {
  const calls: Array<{ capability: string; request: Record<string, unknown> }> = [];
  const make = (capability: string): OpsActionExecutor => ({
    execute: async (a) => {
      calls.push({ capability, request: a.request });
      return { kind: "succeeded", result: {} };
    },
  });
  return {
    calls,
    executors: { "messaging.message_driver": make("messaging.message_driver"), "messaging.text_driver": make("messaging.text_driver"), "followups.open_case": make("followups.open_case") },
  };
}
