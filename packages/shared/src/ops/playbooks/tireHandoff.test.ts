import { describe, expect, it } from "vitest";
import type { TireSignalEpisode } from "../../samsara/tireStateSchema.js";
import type { TrailerAirStanding, TrailerAirVerdict } from "../../samsara/trailerAir.js";
import { TIRE_DEAD_AFTER_JOB_MS, TIRE_HANDOFF_MAX_BYTES, tireHandoffSummary, trailerTireHandoffs, truckDeadSensorHandoffs, truckTireHandoffs } from "./tireHandoff.js";
import { TIRE_TEXT_LOSS } from "./tires.js";

// Synthetic ids and shapes, no fleet data.
const TRUCK = "00000000-0000-4000-8000-0000000000c1";
const TRAILER = "00000000-0000-4000-8000-0000000000d1";
const ep = (over: Partial<TireSignalEpisode>): TireSignalEpisode => ({
  id: "ep-1",
  vehicleId: TRUCK,
  positions: ["axle2tirefromleft1"],
  kind: "air_loss",
  startedAt: "2026-12-08T10:00:00.000Z",
  lastAt: "2026-12-08T10:30:00.000Z",
  endedAt: null,
  peak: 0.25,
  detail: { lossNow: 0.25, commonModeChecked: true },
  ...over,
});

describe("truck tire hand-offs", () => {
  it("an open flat and an open compared loss at the text line are handed over; the episode id is the key", () => {
    const out = truckTireHandoffs([
      ep({ id: "ep-flat", kind: "flat", peak: 3, detail: {} }),
      ep({ id: "ep-loss", detail: { lossNow: TIRE_TEXT_LOSS, commonModeChecked: true } }),
    ]);
    expect(out.map((h) => [h.kind, h.sourceKind, h.sourceId, h.since])).toEqual([
      ["truck_flat", "tire_signal_episode", "ep-flat", "2026-12-08T10:00:00.000Z"],
      ["truck_air_loss", "tire_signal_episode", "ep-loss", "2026-12-08T10:00:00.000Z"],
    ]);
    expect(out[1]!.unit).toEqual({ kind: "truck", vehicleId: TRUCK });
  });

  it("a loss under the line, a loss not compared with the truck's other tires, an ended episode and the shop-only kinds are not", () => {
    expect(
      truckTireHandoffs([
        ep({ detail: { lossNow: TIRE_TEXT_LOSS - 0.01, commonModeChecked: true }, peak: TIRE_TEXT_LOSS - 0.01 }),
        ep({ detail: { lossNow: 0.4, commonModeChecked: false } }),
        ep({ kind: "flat", endedAt: "2026-12-08T11:00:00.000Z" }),
        ep({ kind: "slow_leak", peak: 3 }),
        ep({ kind: "dead_sensor", peak: null }),
        ep({ kind: "hot_wheel", peak: 30 }),
      ]),
    ).toEqual([]);
  });

  it("reads the loss the way the tires gate does: the worst moment's lossNow, else the peak", () => {
    const [h] = truckTireHandoffs([ep({ peak: 0.31, detail: { commonModeChecked: true } })]);
    expect(h!.facts.lossNow).toBe(0.31);
    expect(tireHandoffSummary(h!)).toContain("31% below the truck's other tires");
  });
});

describe("a stale open episode is still handed over, and says how old it is (audit ruling T1#3)", () => {
  it("a flat last read a day ago is handed over, its summary naming the last reading", () => {
    const [h] = truckTireHandoffs([ep({ kind: "flat", peak: 3, detail: {}, lastAt: "2026-12-07T19:35:14.000Z" })]);
    expect(h!.kind).toBe("truck_flat");
    expect(tireHandoffSummary(h!)).toBe("A tire reads flat (axle2tirefromleft1). Last read 2026-12-07 19:35 UTC.");
  });

  it("an episode with no readable last reading says so instead of inventing one", () => {
    const [h] = truckTireHandoffs([ep({ kind: "flat", peak: 3, detail: {}, lastAt: "not a time" })]);
    expect(tireHandoffSummary(h!)).toBe("A tire reads flat (axle2tirefromleft1). Last read: unknown.");
  });
});

describe("dead sensor after a tire job (D-RW44)", () => {
  const dead = (over: Partial<TireSignalEpisode>) => ep({ id: "ep-dead", kind: "dead_sensor", peak: null, detail: {}, ...over });
  const at = (ms: number) => new Date(Date.parse("2026-12-08T10:00:00.000Z") - ms).toISOString();

  it("an open dead sensor that opened within the week after a tire job is handed over, naming the newest job before it", () => {
    const jobs = new Map([[TRUCK, [at(5 * 86_400_000), at(3_600_000), "2026-12-09T10:00:00.000Z"]]]);
    const [h, ...rest] = truckDeadSensorHandoffs([dead({})], jobs);
    expect(rest).toEqual([]);
    expect([h!.kind, h!.sourceKind, h!.sourceId, h!.since]).toEqual(["truck_dead_sensor_after_tire_job", "tire_signal_episode", "ep-dead", "2026-12-08T10:00:00.000Z"]);
    expect(h!.facts.tireJobAt).toBe(at(3_600_000));
    expect(tireHandoffSummary(h!)).toBe(
      "A tire sensor stopped reporting after a tire job (axle2tirefromleft1; job opened 2026-12-08): check the sensor was refitted. Last read 2026-12-08 10:30 UTC.",
    );
  });

  it("a plain dead sensor is not: no job, a job only after it, a job older than the week, an ended episode, another truck's job", () => {
    const old = new Map([[TRUCK, [at(TIRE_DEAD_AFTER_JOB_MS + 1)]]]);
    expect(truckDeadSensorHandoffs([dead({})], new Map())).toEqual([]);
    expect(truckDeadSensorHandoffs([dead({})], new Map([[TRUCK, ["2026-12-08T10:00:00.001Z"]]]))).toEqual([]);
    expect(truckDeadSensorHandoffs([dead({})], old)).toEqual([]);
    expect(truckDeadSensorHandoffs([dead({ endedAt: "2026-12-08T12:00:00.000Z" })], new Map([[TRUCK, [at(3_600_000)]]]))).toEqual([]);
    expect(truckDeadSensorHandoffs([dead({ vehicleId: "00000000-0000-4000-8000-0000000000c2" })], new Map([[TRUCK, [at(3_600_000)]]]))).toEqual([]);
  });

  it("the week's edge counts, and the other kinds never come out of it, even on a job truck", () => {
    const edge = new Map([[TRUCK, [at(TIRE_DEAD_AFTER_JOB_MS)]]]);
    expect(truckDeadSensorHandoffs([dead({})], edge)).toHaveLength(1);
    expect(truckDeadSensorHandoffs([ep({ kind: "flat" }), ep({ kind: "slow_leak" }), ep({ kind: "hot_wheel" })], edge)).toEqual([]);
  });

  it("stays under the payload budget", () => {
    const [h] = truckDeadSensorHandoffs([dead({ positions: ["axle4tirefromleft4", "axle4tirefromleft3"] })], new Map([[TRUCK, [at(1)]]]));
    expect(JSON.stringify(h).length).toBeLessThan(TIRE_HANDOFF_MAX_BYTES);
    expect(h!.facts.positions).toBe("axle4tirefromleft3,axle4tirefromleft4");
  });
});

const verdict = (over: Partial<TrailerAirVerdict>): TrailerAirVerdict => ({
  days: 14,
  hookups: 28,
  litHookups: 14,
  refillsFinished: 14,
  refillMedianMin: 40,
  refillP90Min: 61.25,
  refillMedianFirstHalfMin: 30,
  refillMedianSecondHalfMin: 50,
  refillsUnhooked: 0,
  unhookedShare: 0,
  onRoadEpisodes: 2,
  leak: true,
  refillNeverFinishes: false,
  ...over,
});
const standing = (over: Partial<TrailerAirStanding>): TrailerAirStanding => ({
  trailerId: TRAILER,
  asOfDay: "2026-12-07",
  verdict: verdict({}),
  leakSince: "2026-11-20",
  refillNeverFinishesSince: null,
  ...over,
});

describe("trailer tire hand-offs", () => {
  it("a leak is keyed by the trailer, the kind and the first day of its bad run", () => {
    const [h] = trailerTireHandoffs([standing({})]);
    expect(h).toMatchObject({
      unit: { kind: "trailer", trailerId: TRAILER },
      kind: "trailer_leak",
      sourceKind: "trailer_air_streak",
      sourceId: `${TRAILER}:trailer_leak:2026-11-20`,
      since: "2026-11-20",
      facts: { asOfDay: "2026-12-07", refillMedianMin: 40, refillP90Min: 61.3 },
    });
  });

  it("the same bad run seen a week later is the same key, so the door records nothing new", () => {
    const a = trailerTireHandoffs([standing({})])[0]!.sourceId;
    const b = trailerTireHandoffs([standing({ asOfDay: "2026-12-14" })])[0]!.sourceId;
    expect(b).toBe(a);
  });

  it("both verdicts on one trailer are two hand-offs to its one case; a good trailer is none", () => {
    const both = standing({ verdict: verdict({ refillNeverFinishes: true, refillsUnhooked: 30 }), refillNeverFinishesSince: "2026-11-25" });
    expect(trailerTireHandoffs([both, standing({ verdict: verdict({ leak: false }), leakSince: null })]).map((h) => h.kind)).toEqual(["trailer_leak", "trailer_refill_never_finishes"]);
  });

  it("'refill never finishes' never claims a leak to the shop", () => {
    const [h] = trailerTireHandoffs([standing({ verdict: verdict({ leak: false, refillNeverFinishes: true, refillsFinished: 2, refillsUnhooked: 18 }), leakSince: null, refillNeverFinishesSince: "2026-11-25" })]);
    const said = tireHandoffSummary(h!);
    expect(said).toContain("18 of 20 hook-up refills");
    expect(said).not.toMatch(/leak/i);
  });
});

describe("the hand-off fits the breakdown event (0681's 4 KB payload)", () => {
  it(`each kind's JSON stays under ${TIRE_HANDOFF_MAX_BYTES} bytes at its largest`, () => {
    const big = 123456.789;
    const all = [
      ...truckTireHandoffs([ep({ kind: "flat", positions: ["axle6tirefromleft4", "axle6tirefromleft3"], peak: big, detail: { gaugeNowKpa: big, gaugeUsualKpa: big } })]),
      ...truckTireHandoffs([ep({ peak: big, detail: { lossNow: big, commonModeChecked: true, gaugeNowKpa: big, gaugeUsualKpa: big } })]),
      ...trailerTireHandoffs([
        standing({
          verdict: verdict({ hookups: big, litHookups: big, refillsFinished: big, refillMedianMin: big, refillP90Min: big, refillMedianFirstHalfMin: big, refillMedianSecondHalfMin: big, refillsUnhooked: big, unhookedShare: 0.123456, onRoadEpisodes: big, refillNeverFinishes: true }),
          refillNeverFinishesSince: "2026-11-25",
        }),
      ]),
    ];
    expect(all.map((h) => h.kind).sort()).toEqual(["trailer_leak", "trailer_refill_never_finishes", "truck_air_loss", "truck_flat"]);
    for (const h of all) expect(JSON.stringify(h).length).toBeLessThan(TIRE_HANDOFF_MAX_BYTES);
  });
});
