import { describe, expect, it } from "vitest";
import { driverMessageCategory, KPA_PER_PSI, type DeskWarning } from "@silvicom/shared";
import { createOpsMemoryStore, type OpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import { opsTick, type AnyPlaybookRuntime, type OpsRunnerDeps } from "../../../modules/ops/index.js";
import type { StoredWarning, TireEpisodeRead } from "../../../modules/samsara/index.js";
import { liveLamps, liveTireEpisodes, startTireRuns } from "./detector.js";
import { tiresRuntime, trailerTiresRuntime } from "./runtime.js";
import { tireSubjectId, toldBands, type TiresWorld, type TrailerTiresWorld } from "./world.js";

// ORC-T1 slice 2: the tire playbooks run on the engine in Shadow (`watch`) — detector → runner → gate → `would_act`
// by `notify_driver` — trucks on their factory TPMS episodes (D-ORC89), trailers on the desk's ATIS lamps (D-ORC85).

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
const kpa = (psi: number) => psi * KPA_PER_PSI;

function episode(over: Partial<TireEpisodeRead> = {}): TireEpisodeRead {
  return { id: EPISODE, vehicleId: TRUCK, position: POS, startedAt: ago(15), lastLowAt: ago(2), endedAt: null, minKpa: kpa(90), baselineKpa: kpa(118), band: "check_next_stop", lowCount: 3, ...over };
}

function trucksWorld(store: OpsMemoryStore, eps: TireEpisodeRead[], readingPsi = 90) {
  return async (_org: string, now: Date): Promise<TiresWorld> => ({
    carrier: "Silvicom",
    episodes: new Map(eps.map((e) => [e.id, e])),
    positions: new Map([[tireSubjectId(TRUCK, POS), { baselineKpa: kpa(118), samples: 40, lastKpa: kpa(readingPsi), lastAt: ago(2, now), dropoutCount: 0 }]]),
    axleTires: new Map([[TRUCK, new Map([[1, 2]])]]),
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

function harness(eps: TireEpisodeRead[], lamps: StoredWarning[], readingPsi = 90) {
  let now = T0;
  const store = createOpsMemoryStore(() => now, ORG);
  store.switches.playbookMode = "watch";
  const trucks = trucksWorld(store, eps, readingPsi);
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

  it("a truck run's subject is the tire and a trailer run's the trailer, keyed to the paired truck for the pilot lists", () => {
    expect(liveTireEpisodes({ episodes: new Map([[EPISODE, episode()]]) })).toEqual([
      { sourceId: EPISODE, subjectKind: "tire", subjectId: `${TRUCK}:${POS}`, vehicleId: TRUCK, since: ago(15) },
    ]);
    const live = liveLamps({ lamps: new Map([[LAMP, lamp()]]), trailers: new Map([["st-512", { id: "trl-1", unitNumber: "T-512", vehicleId: TRUCK }]]), trucksBySamsaraId: new Map() });
    expect(live).toEqual([{ sourceId: LAMP, subjectKind: "trailer", subjectId: "st-512", vehicleId: TRUCK, since: ago(25) }]);
  });
});

describe("tire playbooks on the engine (ORC-T1), in Shadow", () => {
  it("a confirmed low tire: one run, one would-be message by notify_driver, told once however long it stays low", async () => {
    const h = harness([episode()], []);
    for (let i = 0; i < 20; i++) await h.tick();
    expect(h.store.runs.map((r) => [r.playbook_key, r.subject_id])).toEqual([["tires", `${TRUCK}:${POS}`]]);
    const acts = h.wouldAct();
    expect(acts.map((a) => a.stepKey)).toEqual(["check_next_stop"]);
    expect(h.store.actions).toEqual([]); // Shadow sends nothing and opens nothing
  });

  it("the would-be message is categorised maintenance and ends with the STOP line every text carries", async () => {
    const rt = tiresRuntime(trucksWorld(createOpsMemoryStore(() => T0, ORG), [episode()]));
    const { facts } = await rt.gather(ORG, { id: "run-1", source_id: EPISODE, subject_id: `${TRUCK}:${POS}`, vehicle_id: TRUCK } as never, T0);
    const [a] = rt.plan(facts, { id: "run-1" } as never);
    expect(a!.capability).toBe("messaging.notify_driver");
    expect(driverMessageCategory(String(a!.request.templateKey))).toBe("maintenance");
    expect(String(a!.request.text)).toMatch(/^Silvicom: truck 765, .* Reply STOP to end\.$/);
  });

  it("a sensor reading 0 never fires: the open episode's run holds on the dropout and nothing would be sent (D-ORC21.2)", async () => {
    const h = harness([episode()], [], 0);
    for (let i = 0; i < 10; i++) await h.tick();
    expect(h.wouldAct()).toEqual([]);
    expect(h.store.steps.some((s) => s.holdReason === "dropout")).toBe(true);
  });

  it("a lit trailer lamp on a paired truck: one run on the trailer, one would-be message", async () => {
    const h = harness([], [lamp()]);
    for (let i = 0; i < 10; i++) await h.tick();
    expect(h.store.runs.map((r) => [r.playbook_key, r.subject_id])).toEqual([["trailer_tires", "st-512"]]);
    expect(h.wouldAct().map((a) => a.stepKey)).toEqual(["check_next_stop"]);
  });

  it("the lamp's recorded hauler is the truck told, not the trailer's pairing (Q-BD2, T1-9)", async () => {
    const h = harness([], [lamp({ vehicleSamsaraId: "sv-801", detail: { hauler: { found: true } } } as Partial<StoredWarning>)]);
    for (let i = 0; i < 10; i++) await h.tick();
    expect(h.wouldAct()).toHaveLength(1);
    expect(JSON.stringify(h.wouldAct()[0]!.detail)).toContain(HAULER_DRIVER);
    expect(JSON.stringify(h.wouldAct()[0]!.detail)).not.toContain(DRIVER);
    expect(h.store.runs[0]!.vehicle_id).toBe(HAULER);
  });

  it("before the hauler is answered the pairing is used, and the facts say so", async () => {
    const rt = trailerTiresRuntime(trailersWorld(createOpsMemoryStore(() => T0, ORG), [lamp({ detail: {} } as Partial<StoredWarning>)]));
    const { facts } = await rt.gather(ORG, { id: "run-1", source_id: LAMP } as never, T0);
    expect(facts).toMatchObject({ truckFrom: "pairing", truckUnit: "765", driverId: DRIVER });
  });

  it("a hauler answered with no truck moving with the trailer is parked: nobody would be texted", async () => {
    const h = harness([], [lamp({ detail: { hauler: { found: false } } } as Partial<StoredWarning>)]);
    for (let i = 0; i < 10; i++) await h.tick();
    expect(h.wouldAct()).toEqual([]);
    expect(h.store.steps.some((s) => s.holdReason === "no_truck")).toBe(true);
  });
});
