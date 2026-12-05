import { describe, expect, it } from "vitest";
import {
  EMPTY_TIRE_STATE,
  foldTireReadings,
  isDeadTireSensor,
  KPA_PER_PSI,
  TIRE_BASELINE_BOOTSTRAP,
  TIRE_DEAD_SENSOR_READINGS,
  tireBandOf,
  tirePositionName,
  tirePositionOf,
  type TireEpisode,
  type TirePositionState,
  type TireReading,
} from "./tirePressure.js";

// ORC-P3 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC21.2). Synthetic sequences shaped like the measured ones (2026-12-01 and
// the 30-day pull of 2026-12-03): healthy tires between 107 and 125 psi through the day, intermittent zeros among
// them, one sensor reading 0 for three days, a slow leak, and a single low blip. Readings every five minutes, as
// the sensors report and the collector polls.
const kpa = (psi: number) => psi * KPA_PER_PSI;
const T0 = Date.parse("2026-11-10T00:00:00Z");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();
/** A healthy day: 107 psi at the coldest hour, 125 at the warmest, every five minutes. */
const healthyPsi = (min: number) => 116 + 9 * Math.sin((2 * Math.PI * min) / 1440);
const series = (fromMin: number, count: number, psi: (min: number) => number): TireReading[] =>
  Array.from({ length: count }, (_, i) => ({ kpa: kpa(psi(fromMin + i * 5)), at: at(fromMin + i * 5) }));

interface Replay {
  state: TirePositionState;
  open: TireEpisode | null;
  opened: TireEpisode[];
  ended: TireEpisode[];
  dropouts: number;
}
/** Fold one reading at a time — exactly what the five-minute poll does. */
function replay(readings: readonly TireReading[], start: TirePositionState = EMPTY_TIRE_STATE): Replay {
  const r: Replay = { state: start, open: null, opened: [], ended: [], dropouts: 0 };
  for (const reading of readings) {
    const out = foldTireReadings(r.state, r.open, [reading]);
    r.state = out.state;
    r.open = out.open;
    r.dropouts += out.dropouts;
    for (const e of out.episodes) {
      if (e.change === "opened") r.opened.push(e.episode);
      if (e.episode.endedAt) r.ended.push(e.episode);
    }
  }
  return r;
}
/** Two healthy days, so the baseline is past its bootstrap and settled. */
const settled = () => replay(series(0, 576, healthyPsi));

describe("tire bands (D-ORC21.2)", () => {
  const base = kpa(120);
  it("judges a reading against the position's baseline, worst band first", () => {
    expect(tireBandOf(kpa(110), base)).toBeNull();
    expect(tireBandOf(kpa(95), base)).toBe("check_next_stop");
    expect(tireBandOf(kpa(84), base)).toBe("stop_safe_place");
    expect(tireBandOf(kpa(81), kpa(140))).toBe("do_not_move_call");
  });
  it("below the absolute floor is do_not_move_call whatever the baseline, even before one exists", () => {
    expect(tireBandOf(kpa(79), null)).toBe("do_not_move_call");
    expect(tireBandOf(kpa(79), kpa(85))).toBe("do_not_move_call");
  });
  it("a dropout has no band at all: 0 and near-0 are a silent sensor, not a flat", () => {
    expect(tireBandOf(0, base)).toBeNull();
    expect(tireBandOf(kpa(19), base)).toBeNull();
  });
  it("without a baseline only the absolute floor is judged", () => {
    expect(tireBandOf(kpa(90), null)).toBeNull();
  });
});

describe("foldTireReadings — the replay shapes (ORC-P3: dropouts never fire)", () => {
  it("a healthy day's swing between 107 and 125 psi opens nothing, and the baseline settles near the warm end", () => {
    const r = settled();
    expect(r.opened).toEqual([]);
    expect(r.state.samples).toBe(576);
    const base = r.state.baselineKpa! / KPA_PER_PSI;
    expect(base).toBeGreaterThan(112);
    expect(base).toBeLessThan(126);
  });

  it("intermittent zeros among 107–125 psi never open an episode, and are counted as dropouts", () => {
    const readings = series(0, 864, healthyPsi).map((x, i) => (i % 25 === 7 || i % 31 === 3 ? { ...x, kpa: 0 } : x));
    const r = replay(readings);
    expect(r.dropouts).toBeGreaterThan(50);
    expect(r.opened).toEqual([]);
    expect(isDeadTireSensor(r.state)).toBe(false);
  });

  it("a run of zeros in the middle of a low streak neither confirms nor breaks it", () => {
    const s = settled().state;
    const low = kpa(90);
    const r = replay(
      [
        { kpa: low, at: at(3000) },
        { kpa: 0, at: at(3005) },
        { kpa: 0, at: at(3010) },
        { kpa: low, at: at(3015) },
      ],
      s,
    );
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]!.lowCount).toBe(2);
    expect(r.opened[0]!.minKpa).toBe(low);
  });

  it("one tire reading 0 for three days is a dead sensor, and still opens nothing", () => {
    const s = settled().state;
    const r = replay(series(3000, 864, () => 0), s);
    expect(r.opened).toEqual([]);
    expect(r.dropouts).toBe(864);
    expect(isDeadTireSensor(r.state)).toBe(true);
    expect(r.state.baselineKpa).toBe(s.baselineKpa);
  });

  it("a dead sensor is counted in readings, not hours: one zero at shutdown and a quiet night is not dead", () => {
    const s = settled().state;
    const r = replay([{ kpa: 0, at: at(3000) }, { kpa: 0, at: at(3005) }], s);
    expect(isDeadTireSensor(r.state)).toBe(false);
    const dead = replay(series(3000, TIRE_DEAD_SENSOR_READINGS, () => 0), s);
    expect(isDeadTireSensor(dead.state)).toBe(true);
    // One healthy reading revives it.
    expect(isDeadTireSensor(replay([{ kpa: kpa(118), at: at(4000) }], dead.state).state)).toBe(false);
  });

  it("a slow leak opens one episode, at check_next_stop, and its band worsens as it drains", () => {
    const s = settled().state;
    // From ~116 psi, two psi an hour, for a day.
    const r = replay(series(3000, 288, (m) => 116 - ((m - 3000) / 60) * 2), s);
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]!.band).toBe("check_next_stop");
    expect(r.open?.band).toBe("do_not_move_call");
    expect(r.open!.minKpa).toBeLessThan(kpa(80));
  });

  it("a fast leak (the 2026-11-19 shape: 113 → 25 psi in 90 minutes) is caught on the third low reading", () => {
    const s = settled().state;
    const psi = [113, 112, 100, 91, 85, 79, 71, 62, 55, 45, 40, 35, 30, 25];
    const r = replay(psi.map((p, i) => ({ kpa: kpa(p), at: at(3000 + i * 5) })), s);
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]!.startedAt).toBe(at(3015));
    expect(r.opened[0]!.lastLowAt).toBe(at(3025));
    expect(r.open!.band).toBe("do_not_move_call");
  });

  it("a single low blip opens nothing, and the next in-band reading forgets it", () => {
    const s = settled().state;
    const r = replay([{ kpa: kpa(85), at: at(3000) }, { kpa: kpa(116), at: at(3005) }, { kpa: kpa(85), at: at(3010) }], s);
    expect(r.opened).toEqual([]);
    expect(r.state.lowCount).toBe(1);
  });

  it("two low readings under ten minutes apart open nothing yet; the third, ten minutes on, does", () => {
    const s = settled().state;
    const two = replay([{ kpa: kpa(90), at: at(3000) }, { kpa: kpa(90), at: at(3005) }], s);
    expect(two.opened).toEqual([]);
    const three = replay([{ kpa: kpa(90), at: at(3010) }], two.state);
    expect(three.opened).toHaveLength(1);
  });

  it("an episode ends on two in-band readings ten minutes apart, never on one", () => {
    const s = settled().state;
    const open = replay(series(3000, 4, () => 90), s);
    expect(open.open).not.toBeNull();
    const one = foldTireReadings(open.state, open.open, [{ kpa: kpa(118), at: at(3100) }]);
    expect(one.open).not.toBeNull();
    const ended = foldTireReadings(one.state, one.open, [{ kpa: kpa(118), at: at(3105) }, { kpa: kpa(118), at: at(3110) }]);
    expect(ended.open).toBeNull();
    expect(ended.episodes).toEqual([{ episode: expect.objectContaining({ endedAt: at(3110) }), change: "changed" }]);
  });

  it("a low reading never moves the baseline toward it — the leak cannot drag its own yardstick down", () => {
    const s = settled().state;
    const r = replay(series(3000, 200, () => 90), s);
    expect(r.state.baselineKpa).toBe(s.baselineKpa);
  });

  it("polling the same reading twice changes nothing", () => {
    const s = settled().state;
    const once = foldTireReadings(s, null, [{ kpa: kpa(90), at: at(3000) }]);
    const twice = foldTireReadings(once.state, once.open, [{ kpa: kpa(90), at: at(3000) }]);
    expect(twice.state).toEqual(once.state);
    expect(twice.episodes).toEqual([]);
  });

  it("the baseline is a plain mean during its bootstrap, then a slow tracker", () => {
    const r = replay(series(0, TIRE_BASELINE_BOOTSTRAP, () => 120));
    expect(r.state.baselineKpa).toBeCloseTo(kpa(120), 6);
    const next = foldTireReadings(r.state, null, [{ kpa: kpa(200), at: at(1000) }]);
    expect(next.state.baselineKpa! - r.state.baselineKpa!).toBeLessThan(0.1);
  });

  it("a tire already flat when first seen is caught by the absolute floor, with no baseline to compare", () => {
    const r = replay(series(0, 3, () => 23));
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]!.band).toBe("do_not_move_call");
  });
});

describe("tire positions in words", () => {
  it("names steer and dual positions as a driver would", () => {
    expect(tirePositionName("axle1tirefromleft1", 2)).toBe("left front steer tire");
    expect(tirePositionName("axle1tirefromleft2", 2)).toBe("right front steer tire");
    expect(tirePositionName("axle2tirefromleft1", 4)).toBe("left outer tire on the front drive axle");
    expect(tirePositionName("axle3tirefromleft3", 4)).toBe("right inner tire on the rear drive axle");
    expect(tirePositionName("axle3tirefromleft2", 2)).toBe("right tire on the rear drive axle");
  });
  it("reads a position from its reading id, and nothing else", () => {
    expect(tirePositionOf("axle2tirefromleft4pressure")).toBe("axle2tirefromleft4");
    expect(tirePositionOf("atisLamp")).toBeNull();
    expect(tirePositionOf("axle7tirefromleft1pressure")).toBeNull();
  });
});
