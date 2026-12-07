import { describe, expect, it } from "vitest";
import { TIRE_ABSOLUTE_FLAT_READINGS } from "./tireFrame.js";
import { foldTruckPoll, TIRE_AIR_LOSS_RECORD, type TirePollReading, type TireTruckPollInput, type TireTruckPollResult } from "./tirePoll.js";
import type { TireSignalEpisode, TireTruckState } from "./tireStateSchema.js";
import type { TireSensorState } from "./tireSignal.js";

// ORC-T1 v2 T1-6: one truck's poll, folded the way the collector folds it — a reading every 5 minutes for every
// tire, the wheel's temperature swinging over the day and pressure following it (synthetic, no fleet data).
const T0 = Date.parse("2026-11-01T00:00:00Z");
const STEP = 5 * 60_000;
const PER_DAY = 86_400_000 / STEP;
const at = (i: number) => new Date(T0 + i * STEP).toISOString();
const tempAt = (i: number) => Math.round(20 + 15 * Math.sin((2 * Math.PI * i) / PER_DAY));
const POS = ["axle1tirefromleft1", "axle1tirefromleft2", "axle2tirefromleft1", "axle2tirefromleft2", "axle2tirefromleft3", "axle2tirefromleft4"];

interface Truck {
  sensors: Map<string, TireSensorState>;
  truck: TireTruckState | null;
  open: TireSignalEpisode[];
  last: TireTruckPollResult | null;
  log: Array<{ i: number; opened: string[]; ended: string[] }>;
}

/** Drives one truck poll by poll; `tire(p, i)` gives a reading (or null for silence) — default healthy at 700. */
function run(polls: number, tire: (p: string, i: number) => Partial<TirePollReading> | null = () => ({}), opts: Partial<TireTruckPollInput> = {}, t?: Truck, from = 0): Truck {
  const s: Truck = t ?? { sensors: new Map(), truck: null, open: [], last: null, log: [] };
  for (let i = from; i < from + polls; i++) {
    const readings = POS.flatMap((p) => {
      const r = tire(p, i);
      if (r === null) return [];
      const T = tempAt(i);
      return [{ position: p, kpa: Math.round((700 + 2.5 * (T - 20)) / 4) * 4, tempC: T, at: at(i), ...r }];
    });
    const out = foldTruckPoll({
      vehicleId: "v1",
      truck: s.truck,
      encoding: opts.encoding ?? s.truck?.encoding ?? "gauge",
      sensors: s.sensors,
      open: s.open,
      readings,
      baro: { kpa: 99, at: at(i) },
      fleetSlopes: [],
      ...opts,
    });
    for (const [p, st] of out.sensors) s.sensors.set(p, st);
    s.truck = out.truck;
    let k = 0;
    const ended = out.changed.filter((e) => e.endedAt).map((e) => `${e.kind}:${e.positions.join("+")}`);
    s.open = [
      ...s.open.flatMap((e) => {
        const c = out.changed.find((x) => x.id === e.id);
        return c ? (c.endedAt ? [] : [c]) : [e];
      }),
      ...out.opened.map((e) => ({ ...e, id: `ep-${i}-${k++}` })),
    ];
    if (out.opened.length || ended.length) s.log.push({ i, opened: out.opened.map((e) => `${e.kind}:${e.positions.join("+")}`), ended });
    s.last = out;
  }
  return s;
}

const opened = (t: Truck) => t.log.flatMap((l) => l.opened);

describe("foldTruckPoll — a healthy truck through days of weather opens nothing", () => {
  it("five days of daily temperature swing: no episode, and every tire ready", () => {
    const t = run(5 * PER_DAY);
    expect(opened(t)).toEqual([]);
    expect([...t.last!.signals.values()].every((g) => g.ready)).toBe(true);
  });

  it("a cold front that drops every tire by 15 % together is not air loss (common mode)", () => {
    const t = run(4 * PER_DAY);
    run(PER_DAY / 2, (_p, i) => ({ kpa: Math.round((700 * 0.85 + 2.5 * (tempAt(i) - 20)) / 4) * 4 }), {}, t, 4 * PER_DAY);
    expect(opened(t)).toEqual([]);
    expect(t.last!.signals.get(POS[0]!)!.airLoss!).toBeGreaterThan(0.1); // each tire alone WOULD read as loss
  });

  it("a poll that repeats the newest readings (/readings/latest while parked) moves nothing and opens nothing", () => {
    const t = run(2, (p) => (p === POS[0] ? { kpa: 4, tempC: 15 } : {}));
    const again = foldTruckPoll({ vehicleId: "v1", truck: t.truck, encoding: "gauge", sensors: t.sensors, open: t.open, readings: POS.map((p) => ({ position: p, kpa: p === POS[0] ? 4 : 700, tempC: 15, at: at(1) })), baro: null, fleetSlopes: [] });
    expect(again.sensors.size).toBe(0);
    expect(again.opened).toEqual([]);
    expect(again.changed).toEqual([]);
  });
});

describe("foldTruckPoll — signals become episodes", () => {
  it("a flat on a new sensor opens on its second reading, before anything is learned, and ends after two ordinary readings", () => {
    const t = run(2, (p) => (p === POS[0] ? { kpa: 4, tempC: 15 } : {}));
    expect(t.log[0]).toMatchObject({ i: 1, opened: [`flat:${POS[0]}`] });
    run(1, () => ({}), {}, t, 2);
    expect(t.log).toHaveLength(1);
    run(1, () => ({}), {}, t, 3);
    expect(t.log[1]).toMatchObject({ i: 3, ended: [`flat:${POS[0]}`] });
  });

  it("dropouts between a flat's readings neither end it nor reopen it (replay 2026-12-06: 800's flat reopened six times)", () => {
    const t = run(2, (p) => (p === POS[0] ? { kpa: 104, tempC: 15 } : {}));
    for (let k = 0; k < 6; k++) {
      run(1, (p) => (p === POS[0] ? { kpa: 0, tempC: 0 } : {}), {}, t, 2 + 2 * k);
      run(1, (p) => (p === POS[0] ? { kpa: 104, tempC: 15 } : {}), {}, t, 3 + 2 * k);
    }
    expect(opened(t)).toEqual([`flat:${POS[0]}`]);
    expect(t.log.flatMap((l) => l.ended)).toEqual([]);
  });

  it("one tire losing 15 % against its truck opens air_loss on that tire only", () => {
    const t = run(4 * PER_DAY);
    run(12, (p, i) => (p === POS[3] ? { kpa: Math.round((700 * 0.85 + 2.5 * (tempAt(i) - 20)) / 4) * 4 } : {}), {}, t, 4 * PER_DAY);
    expect(opened(t)).toEqual([`air_loss:${POS[3]}`]);
    const ep = t.open.find((e) => e.kind === "air_loss")!;
    expect(ep.peak!).toBeGreaterThan(TIRE_AIR_LOSS_RECORD);
    expect(ep.detail).toMatchObject({ commonModeChecked: true, ready: true });
  });

  it("dropouts (0 kPa at 0 °C) never open a flat; enough of them open dead_sensor", () => {
    const t = run(40, (p) => (p === POS[1] ? { kpa: 0, tempC: 0 } : {}));
    expect(opened(t)).toEqual([`dead_sensor:${POS[1]}`]);
  });

  it("a sensor dead every night and alive by day is ONE dead_sensor episode; a day of answers ends it", () => {
    const t = run(1);
    let i = 1;
    for (let night = 0; night < 3; night++) {
      run(40, (p) => (p === POS[1] ? { kpa: 0, tempC: 0 } : {}), {}, t, i);
      i += 40;
      run(PER_DAY / 2, () => ({}), {}, t, i);
      i += PER_DAY / 2;
    }
    expect(opened(t)).toEqual([`dead_sensor:${POS[1]}`]);
    run(PER_DAY, () => ({}), {}, t, i);
    expect(t.log.at(-1)!.ended).toEqual([`dead_sensor:${POS[1]}`]);
  });

  it("a truck that sends nothing ends nothing: silence proves nothing", () => {
    const t = run(2, (p) => (p === POS[0] ? { kpa: 4, tempC: 15 } : {}));
    run(50, () => null, {}, t, 2);
    expect(t.open.map((e) => e.kind)).toEqual(["flat"]);
  });
});

describe("foldTruckPoll — the truck's facts", () => {
  it("a flat near zero proves gauge; one parked at the barometer for six hours proves absolute; never over a tire check", () => {
    const g = run(2, (p) => (p === POS[0] ? { kpa: 4, tempC: 15 } : {}), { encoding: "unknown" });
    expect(g.truck).toMatchObject({ encoding: "gauge", encodingSource: "observed_flat" });
    const a = run(TIRE_ABSOLUTE_FLAT_READINGS + 1, (p) => (p === POS[0] ? { kpa: 100, tempC: 15 } : {}), { encoding: "unknown" });
    expect(a.truck).toMatchObject({ encoding: "absolute", encodingSource: "observed_flat" });
    const checked: TireTruckState = { vehicleId: "v1", encoding: "absolute", encodingSource: "tire_check", encodingProvenAt: at(0), baroKpa: 99, baroAt: at(0), swaps: {}, usualExcess: {} };
    const c = run(2, (p) => (p === POS[0] ? { kpa: 4, tempC: 15 } : {}), { encoding: "absolute" }, { sensors: new Map(), truck: checked, open: [], last: null, log: [] });
    expect(c.truck).toMatchObject({ encoding: "absolute", encodingSource: "tire_check" });
  });

  it("a dropout right after a flat on an absolute sensor proves nothing (replay 2026-12-06: 842 read as gauge)", () => {
    const t = run(3, (p, i) => (p === POS[0] ? (i < 2 ? { kpa: 104, tempC: 17 } : { kpa: 0, tempC: 0 }) : {}), { encoding: "unknown" });
    expect(t.truck).toMatchObject({ encoding: "unknown", encodingSource: "none" });
  });

  it("two tires that trade pressure and temperature are a swap, and a flat on either is the pair's", () => {
    const [A, B] = [POS[2]!, POS[4]!];
    const t = run(3, (p) => (p === A ? { kpa: 760, tempC: 30 } : p === B ? { kpa: 680, tempC: 22 } : { kpa: 700, tempC: 20 }));
    run(1, (p) => (p === A ? { kpa: 680, tempC: 22 } : p === B ? { kpa: 760, tempC: 30 } : { kpa: 700, tempC: 20 }), {}, t, 3);
    expect(Object.keys(t.truck!.swaps)).toEqual([[A, B].sort().join("|")]);
    run(2, (p) => (p === B ? { kpa: 4, tempC: 20 } : { kpa: 700, tempC: 20 }), {}, t, 4);
    expect(opened(t)).toEqual([`flat:${[A, B].sort().join("+")}`]);
  });

  it("a wheel 60 °C over its truck, against its usual few degrees, is a hot wheel (Shadow fact)", () => {
    const t = run(PER_DAY / 4);
    run(1, (p, i) => (p === POS[4] ? { tempC: tempAt(i) + 60 } : {}), {}, t, PER_DAY / 4);
    expect(opened(t)).toEqual([`hot_wheel:${POS[4]}`]);
  });
});
