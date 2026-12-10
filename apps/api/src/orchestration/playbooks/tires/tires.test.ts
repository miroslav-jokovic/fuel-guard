import { describe, expect, it } from "vitest";
import { driverMessageCategory, type DeskWarning, type TireSignalEpisode } from "@silvicom/shared";
import { createOpsMemoryStore, type OpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import { opsTick, type AnyPlaybookRuntime, type OpsRunnerDeps } from "../../../modules/ops/index.js";
import type { StoredWarning } from "../../../modules/samsara/index.js";
import { liveLamps, liveTireEpisodes, startTireRuns } from "./detector.js";
import { tiresFactsOf, tiresRuntime, trailerTiresRuntime } from "./runtime.js";
import { tireSubjectId, toldBands, type TiresWorld, type TrailerTiresWorld } from "./world.js";

// ORC-T1: the tire playbooks run on the engine in Shadow (`watch`) — detector → runner → gate → `would_act` by
// `notify_driver` — trucks on the tire data contract's signal episodes (v2, T1-8), trailers on the desk's ATIS lamps.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const TRUCK = "00000000-0000-4000-8000-00000000c765";
const DRIVER = "00000000-0000-4000-8000-00000000d001";
const EPISODE = "00000000-0000-4000-8000-0000000000e1";
const LAMP = "00000000-0000-4000-8000-0000000000f1";
const HAULER = "00000000-0000-4000-8000-00000000c801";
const HAULER_DRIVER = "00000000-0000-4000-8000-00000000d002";
const POS = "axle1tirefromleft1";
const T0 = new Date("2026-12-04T17:00:00Z");
const ago = (min: number, from = T0) => new Date(from.getTime() - min * 60_000).toISOString();
const POS2 = "axle1tirefromleft2";

function episode(over: Partial<TireSignalEpisode> = {}): TireSignalEpisode {
  return {
    id: EPISODE, vehicleId: TRUCK, positions: [POS], kind: "air_loss", startedAt: ago(15), lastAt: ago(2), endedAt: null, peak: 0.28,
    detail: { lossNow: 0.25, commonModeChecked: true, encoding: "absolute", ready: true, pair: false, gaugeNowKpa: 621, gaugeUsualKpa: 814 },
    ...over,
  };
}

function trucksWorld(store: OpsMemoryStore, eps: TireSignalEpisode[], opts: { readingAgoMin?: number; jobs?: string[] } = {}) {
  return async (_org: string, now: Date): Promise<TiresWorld> => ({
    carrier: "Silvicom",
    episodes: new Map(eps.map((e) => [e.id, e])),
    readings: new Map([
      [tireSubjectId(TRUCK, POS), { kpa: 560, at: ago(opts.readingAgoMin ?? 2, now) }],
      [tireSubjectId(TRUCK, POS2), { kpa: 760, at: ago(opts.readingAgoMin ?? 3, now) }],
    ]),
    axleTires: new Map([[TRUCK, new Map([[1, 2]])]]),
    encodings: new Map([[TRUCK, { encoding: "absolute", encodingSource: "same_model" }]]),
    tireJobs: new Map(opts.jobs ? [[TRUCK, opts.jobs]] : []),
    trucks: new Map([[TRUCK, { unitNumber: "765", driverId: DRIVER }]]),
    told: toldBands(await store.recentActs(ORG, "tires", ["would_act", "acted"], ago(60 * 24, now))),
  });
}

function lamp(over: Partial<StoredWarning> = {}): StoredWarning {
  return { id: LAMP, source: "atis", kind: "atis", subjectKind: "trailer", trailerSamsaraId: "st-512", happenedAt: ago(25), endedAt: null, stillActive: true, label: "ATIS", ...over } as StoredWarning;
}

function trailersWorld(store: OpsMemoryStore, lamps: StoredWarning[]) {
  return async (_org: string, now: Date): Promise<TrailerTiresWorld> => ({
    carrier: "Silvicom",
    checkedAt: ago(1, now),
    lamps: new Map(lamps.map((l) => [l.id, l])),
    trailers: new Map([["st-512", { id: "trl-1", unitNumber: "T-512", vehicleId: TRUCK }]]),
    trucks: new Map([
      [TRUCK, { unitNumber: "765", driverId: DRIVER }],
      [HAULER, { unitNumber: "801", driverId: HAULER_DRIVER }],
    ]),
    trucksBySamsaraId: new Map([["sv-801", HAULER]]),
    told: toldBands(await store.recentActs(ORG, "trailer_tires", ["would_act", "acted"], ago(60 * 24, now))),
  });
}

function harness(eps: TireSignalEpisode[], lamps: StoredWarning[], opts: { readingAgoMin?: number; jobs?: string[] } = {}) {
  let now = T0;
  const store = createOpsMemoryStore(() => now, ORG);
  store.switches.playbookMode = "watch";
  const trucks = trucksWorld(store, eps, opts);
  const trailers = trailersWorld(store, lamps);
  const deps: OpsRunnerDeps = {
    store,
    playbooks: new Map<string, AnyPlaybookRuntime>([
      ["tires", tiresRuntime(trucks) as AnyPlaybookRuntime],
      ["trailer_tires", trailerTiresRuntime(trailers) as AnyPlaybookRuntime],
    ]),
    executors: {},
    audit: async () => true,
    dayStart: async () => "2026-12-04T06:00:00.000Z",
    worker: "runner-a",
    now: () => now,
  };
  async function tick() {
    await startTireRuns(store, ORG, await trucks(ORG, now), await trailers(ORG, now));
    await opsTick(deps, false);
    now = new Date(now.getTime() + 60_000);
  }
  const wouldAct = () => store.steps.filter((x) => x.kind === "act" && x.outcome === "would_act");
  return { store, tick, wouldAct };
}

describe("tire detector (ORC-T1) — one run per open episode, one per lit lamp", () => {
  it("an ended episode and an unlit lamp are not live; a lamp with no Samsara trailer cannot be a subject", () => {
    expect(liveTireEpisodes({ episodes: new Map([[EPISODE, episode({ endedAt: ago(1) })]]) })).toEqual([]);
    const trailers = new Map([["st-512", { id: "trl-1", unitNumber: "T-512", vehicleId: TRUCK }]]);
    const trucksBySamsaraId = new Map<string, string>();
    expect(liveLamps({ lamps: new Map([[LAMP, lamp({ stillActive: false })]]), trailers, trucksBySamsaraId })).toEqual([]);
    expect(liveLamps({ lamps: new Map([[LAMP, lamp({ trailerSamsaraId: null } as Partial<DeskWarning>)]]), trailers, trucksBySamsaraId })).toEqual([]);
  });

  it("a truck run's subject is the tire, or a swapped pair's two; a trailer run's the trailer, keyed to the paired truck", () => {
    expect(liveTireEpisodes({ episodes: new Map([[EPISODE, episode()]]) })).toEqual([
      { sourceId: EPISODE, subjectKind: "tire", subjectId: `${TRUCK}:${POS}`, vehicleId: TRUCK, since: ago(15), freshAt: ago(2) },
    ]);
    expect(liveTireEpisodes({ episodes: new Map([[EPISODE, episode({ positions: [POS, POS2] })]]) })[0]!.subjectId).toBe(`${TRUCK}:${POS}+${POS2}`);
    const live = liveLamps({ lamps: new Map([[LAMP, lamp()]]), trailers: new Map([["st-512", { id: "trl-1", unitNumber: "T-512", vehicleId: TRUCK }]]), trucksBySamsaraId: new Map() });
    expect(live).toEqual([{ sourceId: LAMP, subjectKind: "trailer", subjectId: "st-512", vehicleId: TRUCK, since: ago(25) }]);
  });
});

describe("tires v2 facts (T1-8) — read from the signal episode, the truck's encoding and the shop's jobs", () => {
  const world = (eps: TireSignalEpisode[], opts: { jobs?: string[] } = {}) => trucksWorld(createOpsMemoryStore(() => T0, ORG), eps, opts)(ORG, T0);

  it("the loss is the collector's loss NOW against the truck, the reading is the newest of the episode's tires", async () => {
    const f = tiresFactsOf(await world([episode({ positions: [POS, POS2] })]), { source_id: EPISODE });
    expect(f.signal).toMatchObject({ kind: "air_loss", lossNow: 0.25, peak: 0.28, commonModeChecked: true });
    expect(f.reading).toEqual({ kpa: 560, at: ago(2) });
    expect(f.positionName).toBe("left front steer tire or the right front steer tire");
    expect(f).toMatchObject({ encoding: "absolute", encodingSource: "same_model", unitNumber: "765", driverId: DRIVER });
  });

  it("a tire job counts from a day before the flat on; an older one is another tire's story", async () => {
    const flat = episode({ kind: "flat", peak: 104, startedAt: ago(60), detail: {} });
    expect(tiresFactsOf(await world([flat], { jobs: [ago(60 + 23 * 60)] }), { source_id: EPISODE }).tireJobAt).toBe(ago(60 + 23 * 60));
    expect(tiresFactsOf(await world([flat], { jobs: [ago(60 + 25 * 60)] }), { source_id: EPISODE }).tireJobAt).toBeNull();
    expect(tiresFactsOf(await world([episode({ startedAt: ago(60) })], { jobs: [ago(30)] }), { source_id: EPISODE }).tireJobAt).toBe(ago(30));
  });

  it("an episode the fold ended resolves GREEN; a run whose episode is not read at all (a version 1 run) resolves GRAY", async () => {
    const rt = tiresRuntime(trucksWorld(createOpsMemoryStore(() => T0, ORG), [episode({ endedAt: ago(1) })]));
    expect(rt.resolved((await rt.gather(ORG, { source_id: EPISODE } as never, T0)).facts)).toBe("fixed");
    expect(rt.resolved((await rt.gather(ORG, { source_id: "a-0720-episode" } as never, T0)).facts)).toBe("not_a_problem");
  });
});

describe("tire playbooks on the engine (ORC-T1), in Shadow", () => {
  it("a tire 25 % under the truck's others: one run, one would-be message by notify_driver, told once however long it stays", async () => {
    const h = harness([episode()], []);
    for (let i = 0; i < 20; i++) await h.tick();
    expect(h.store.runs.map((r) => [r.playbook_key, r.subject_id])).toEqual([["tires", `${TRUCK}:${POS}`]]);
    expect(h.wouldAct().map((a) => a.stepKey)).toEqual(["stop_safe_place"]);
    expect(h.store.actions).toEqual([]); // Shadow sends nothing and opens nothing
  });

  it("the would-be message is categorised maintenance, in percent and psi (the model's proven encoding), never to add air, with the STOP line", async () => {
    const rt = tiresRuntime(trucksWorld(createOpsMemoryStore(() => T0, ORG), [episode()]));
    const { facts } = await rt.gather(ORG, { id: "run-1", source_id: EPISODE, subject_id: `${TRUCK}:${POS}`, vehicle_id: TRUCK } as never, T0);
    const [a] = rt.plan(facts, { id: "run-1" } as never);
    expect(a!.capability).toBe("messaging.notify_driver");
    expect(driverMessageCategory(String(a!.request.templateKey))).toBe("maintenance");
    expect(String(a!.request.text)).toBe(
      "Silvicom: truck 765, the left front steer tire is about 25% lower than the truck's other tires — 90 psi, it usually runs about 118 psi. Please stop at the nearest safe place, do not add air to this tire, and call the office. Reply STOP to end.",
    );
  });

  it("a small loss is the shop's: the run holds shop_only and nothing would be sent", async () => {
    const h = harness([episode({ peak: 0.14, detail: { ...episode().detail, lossNow: 0.14 } })], []);
    for (let i = 0; i < 10; i++) await h.tick();
    expect(h.wouldAct()).toEqual([]);
    expect(h.store.steps.some((s) => s.holdReason === "shop_only")).toBe(true);
  });

  it("a flat on a truck the shop opened a tire job on is held (842's sensor left in the bay); without the job it is do-not-move", async () => {
    const flat = episode({ kind: "flat", peak: 104, detail: {} });
    const held = harness([flat], [], { jobs: [ago(120)] });
    for (let i = 0; i < 10; i++) await held.tick();
    expect(held.wouldAct()).toEqual([]);
    expect(held.store.steps.some((s) => s.holdReason === "tire_job")).toBe(true);
    const told = harness([flat], []);
    for (let i = 0; i < 10; i++) await told.tick();
    expect(told.wouldAct().map((a) => a.stepKey)).toEqual(["do_not_move_call"]);
  });

  it("a truck whose tires stopped reporting is held on the data (GRAY), and nothing would be sent", async () => {
    const h = harness([episode()], [], { readingAgoMin: 45 });
    for (let i = 0; i < 5; i++) await h.tick();
    expect(h.wouldAct()).toEqual([]);
  });

  it("a lit trailer lamp on a paired truck: one run on the trailer, held as the shop's meter, nothing would be sent (v2)", async () => {
    const h = harness([], [lamp()]);
    for (let i = 0; i < 10; i++) await h.tick();
    expect(h.store.runs.map((r) => [r.playbook_key, r.subject_id])).toEqual([["trailer_tires", "st-512"]]);
    expect(h.wouldAct()).toEqual([]);
    expect(h.store.steps.filter((s) => s.holdReason === "shop_meter")).toHaveLength(1); // final: written once, not every tick
  });

  it("the lamp's recorded hauler is the truck the facts name, not the trailer's pairing (Q-BD2, T1-9)", async () => {
    const rt = trailerTiresRuntime(trailersWorld(createOpsMemoryStore(() => T0, ORG), [lamp({ vehicleSamsaraId: "sv-801", detail: { hauler: { found: true } } } as Partial<StoredWarning>)]));
    const { facts } = await rt.gather(ORG, { id: "run-1", source_id: LAMP } as never, T0);
    expect(facts).toMatchObject({ truckFrom: "hauler", driverId: HAULER_DRIVER });
    const h = harness([], [lamp({ vehicleSamsaraId: "sv-801", detail: { hauler: { found: true } } } as Partial<StoredWarning>)]);
    for (let i = 0; i < 10; i++) await h.tick();
    expect(h.store.runs[0]!.vehicle_id).toBe(HAULER);
  });

  it("before the hauler is answered the pairing is used, and the facts say so", async () => {
    const rt = trailerTiresRuntime(trailersWorld(createOpsMemoryStore(() => T0, ORG), [lamp({ detail: {} } as Partial<StoredWarning>)]));
    const { facts } = await rt.gather(ORG, { id: "run-1", source_id: LAMP } as never, T0);
    expect(facts).toMatchObject({ truckFrom: "pairing", truckUnit: "765", driverId: DRIVER });
  });

  it("a hauler answered with no truck moving with the trailer is parked: the facts name no truck and no driver", async () => {
    const rt = trailerTiresRuntime(trailersWorld(createOpsMemoryStore(() => T0, ORG), [lamp({ detail: { hauler: { found: false } } } as Partial<StoredWarning>)]));
    const { facts } = await rt.gather(ORG, { id: "run-1", source_id: LAMP } as never, T0);
    expect(facts).toMatchObject({ truckFrom: "parked", truckUnit: null, driverId: null });
  });
});
