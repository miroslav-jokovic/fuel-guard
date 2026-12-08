import { describe, expect, it } from "vitest";
import {
  deriveTrailerAirDay,
  lampEpisodes,
  poweredAt,
  trailerAirStanding,
  trailerAirVerdict,
  type TrailerAirDayRow,
  TRAILER_LEAK_MIN_FINISHED,
  TRAILER_NEVER_FINISHES_MIN_LIT,
  type LampReading,
  type SpeedReading,
  type TrailerAirDay,
  type VoltReading,
} from "./trailerAir.js";

// Synthetic shapes of the 2026-12-06 trailer study (no fleet data): voltage every 10 minutes, 13.9 V on tractor power
// and ~0 V parked alone; the lamp reports on a change.
const DAY0 = Date.parse("2026-11-20T06:00:00Z");
const MIN = 60_000;
const DAY = 1440 * MIN;
const m = (n: number) => DAY0 + n * MIN;

/** Voltage every 10 minutes from `from` to `to` (minutes), powered inside the given [on, off) minute ranges. */
function voltage(from: number, to: number, powered: Array<[number, number]>): VoltReading[] {
  const out: VoltReading[] = [];
  for (let t = from; t < to; t += 10) out.push({ at: m(t), volts: powered.some(([a, b]) => t >= a && t < b) ? 13.9 : 0.1 });
  return out;
}
const lampOn = (...ranges: Array<[number, number]>): LampReading[] =>
  ranges.flatMap(([a, b]) => [
    { at: m(a), on: true },
    { at: m(b), on: false },
  ]);

function day(lamp: LampReading[], volts: VoltReading[], speeds: SpeedReading[] = []) {
  return deriveTrailerAirDay({ dayStart: DAY0, dayEnd: DAY0 + DAY, readEnd: DAY0 + DAY + 6 * 60 * MIN, lamp, volts, speeds });
}

describe("power", () => {
  it("a voltage reading stands for at most 15 minutes, and only ≥ 11 V is power", () => {
    const v = [{ at: m(0), volts: 13.9 }];
    expect(poweredAt(v, m(14))).toBe(true);
    expect(poweredAt(v, m(16))).toBe(false);
    expect(poweredAt([{ at: m(0), volts: 10.9 }], m(1))).toBe(false);
  });
});

describe("lamp episodes are read by when they start and how they end", () => {
  it("a lamp that lights at the hook-up and goes dark while the tractor is still on is a FINISHED refill, measured", () => {
    const d = day(lampOn([302, 332]), voltage(-60, 1800, [[300, 600]]));
    expect(d).toMatchObject({ hookups: 1, litHookups: 1, refillsFinishedMin: [30], refillsUnhooked: 0 });
  });

  it("a refill the unhook cuts short is counted as unhooked, never as a length (study §8)", () => {
    // Lamp on at the hook-up, off when the power drops at minute 600 — 298 minutes that measure the connection.
    const d = day(lampOn([302, 600]), voltage(-60, 1800, [[300, 600]]));
    expect(d.refillsFinishedMin).toEqual([]);
    expect(d.refillsUnhooked).toBe(1);
  });

  it("a lamp that reads on after the power is gone (the 127 'outlived' episodes) is unhooked too", () => {
    const d = day(lampOn([302, 640]), voltage(-60, 1800, [[300, 600]]));
    expect(d.refillsUnhooked).toBe(1);
  });

  it("an episode under a minute is a blip: counted, never a refill", () => {
    const d = day([{ at: m(301), on: true }, { at: m(301) + 6_000, on: false }], voltage(-60, 1800, [[300, 600]]));
    expect(d).toMatchObject({ blips: 1, litHookups: 0, refillsFinishedMin: [] });
  });

  it("later than five minutes after the hook-up, the lamp is on-road when moving and parked when standing", () => {
    const volts = voltage(-60, 1800, [[300, 900]]);
    const speeds: SpeedReading[] = [
      { at: m(400), mps: 25 },
      { at: m(700), mps: 0 },
    ];
    const d = day(lampOn([400, 410], [700, 705]), volts, speeds);
    expect(d).toMatchObject({ litHookups: 0, onRoadMinutes: 10, onRoadEpisodes: 1, parkedMinutes: 5 });
  });

  it("an 'on' reading without tractor power is a data fact, not a refill", () => {
    const d = day(lampOn([100, 110]), voltage(-60, 1800, []));
    expect(d.lampOnUnpowered).toBe(1);
    expect(lampEpisodes({ lamp: lampOn([100, 110]), volts: voltage(-60, 1800, []), speeds: [], readEnd: m(1800) })[0]!.cls).toBe("unpowered");
  });

  it("a lamp still on when the data ends is open, and its minutes run to the end of the data", () => {
    const eps = lampEpisodes({ lamp: [{ at: m(302), on: true }], volts: voltage(-60, 400, [[300, 400]]), speeds: [], readEnd: m(400) });
    expect(eps[0]).toMatchObject({ cls: "hookup", ended: "open", minutes: 98 });
  });

  it("an episode and a hook-up belong to the day they START in; the lead-in only tells the state at midnight", () => {
    // Hooked up and lit at 23:50 the day before; the refill runs past midnight. Not this day's.
    const d = day(lampOn([-8, 20]), voltage(-60, 1800, [[-10, 600]]));
    expect(d).toMatchObject({ hookups: 0, litHookups: 0, refillsFinishedMin: [] });
    expect(d.poweredMinutes).toBe(600);
  });

  it("two episodes after one power-on light one hook-up", () => {
    const d = day(lampOn([301, 310], [312, 330]), voltage(-60, 1800, [[300, 600]]));
    expect(d.litHookups).toBe(1);
    expect(d.refillsFinishedMin).toEqual([9]);
  });
});

const quiet: TrailerAirDay = {
  poweredMinutes: 600,
  hookups: 2,
  litHookups: 0,
  refillsFinishedMin: [],
  refillsUnhooked: 0,
  refillsOpen: 0,
  onRoadMinutes: 0,
  onRoadEpisodes: 0,
  parkedMinutes: 0,
  blips: 0,
  lampOnUnpowered: 0,
  lampReadings: 10,
  voltReadings: 144,
  speedReadings: 0,
};

describe("the 14-day verdict", () => {
  it("normal top-ups (the fleet's 0–7 minutes) are neither a leak nor a lamp that never finishes", () => {
    const days = Array.from({ length: 14 }, () => ({ ...quiet, litHookups: 2, refillsFinishedMin: [1, 4] }));
    expect(trailerAirVerdict(days)).toMatchObject({ refillsFinished: 28, leak: false, refillNeverFinishes: false });
  });

  it("enough finished refills with a long median are a measured leak, with its trend by half", () => {
    const days = Array.from({ length: 14 }, (_, i) => ({ ...quiet, litHookups: 1, refillsFinishedMin: [i < 7 ? 20 : 60] }));
    const v = trailerAirVerdict(days);
    expect(v).toMatchObject({ leak: true, refillMedianFirstHalfMin: 20, refillMedianSecondHalfMin: 60, refillNeverFinishes: false });
  });

  it(`fewer than ${TRAILER_LEAK_MIN_FINISHED} finished refills is not enough to call a leak`, () => {
    const days = [{ ...quiet, litHookups: 4, refillsFinishedMin: [60, 60, 60, 60] }];
    expect(trailerAirVerdict(days).leak).toBe(false);
  });

  it("a lamp lit at almost every hook-up and dark only at the unhook is 'refill never finishes', not a leak", () => {
    const days = Array.from({ length: 14 }, () => ({ ...quiet, litHookups: 1, refillsUnhooked: 1 }));
    expect(trailerAirVerdict(days)).toMatchObject({ leak: false, refillNeverFinishes: true, unhookedShare: 1, refillMedianMin: null });
  });

  it(`'refill never finishes' needs ${TRAILER_NEVER_FINISHES_MIN_LIT} lit hook-ups first`, () => {
    const days = Array.from({ length: TRAILER_NEVER_FINISHES_MIN_LIT - 1 }, () => ({ ...quiet, litHookups: 1, refillsUnhooked: 1 }));
    expect(trailerAirVerdict(days).refillNeverFinishes).toBe(false);
  });

  it("one trailer can be both (537632: 19 finished refills, median 87 min, and most cut short)", () => {
    const days = Array.from({ length: 14 }, () => ({ ...quiet, litHookups: 5, refillsFinishedMin: [80], refillsUnhooked: 4 }));
    expect(trailerAirVerdict(days)).toMatchObject({ leak: true, refillNeverFinishes: true });
  });

  it("only the newest 14 days are judged", () => {
    const old = Array.from({ length: 10 }, () => ({ ...quiet, litHookups: 1, refillsFinishedMin: [90] }));
    const recent = Array.from({ length: 14 }, () => ({ ...quiet, litHookups: 1, refillsFinishedMin: [2] }));
    expect(trailerAirVerdict([...old, ...recent])).toMatchObject({ days: 14, leak: false, refillMedianMin: 2 });
  });
});

/** One row per calendar day from `first` for `n` days, each `day(i)`. */
const rowsFrom = (first: string, n: number, day: (i: number) => TrailerAirDay): TrailerAirDayRow[] =>
  Array.from({ length: n }, (_, i) => {
    const t = new Date(Date.parse(`${first}T00:00:00Z`) + i * 86_400_000);
    return { day: t.toISOString().slice(0, 10), facts: day(i) };
  });
const leaky: TrailerAirDay = { ...quiet, litHookups: 1, refillsFinishedMin: [40] };
const cutShort: TrailerAirDay = { ...quiet, litHookups: 1, refillsUnhooked: 1 };

describe("a trailer's standing on a day (the shop hand-off's key, D-RW42)", () => {
  it("judges the 14 CALENDAR days ending on the day, not the newest 14 rows: weeks-old refills of a rarely seen trailer are not judged", () => {
    const old = rowsFrom("2026-10-01", 10, () => leaky); // 10-01 … 10-10
    const st = trailerAirStanding("tr-1", [...old, { day: "2026-11-30", facts: quiet }], "2026-11-30");
    expect(st.verdict).toMatchObject({ days: 1, leak: false });
    expect(st.leakSince).toBeNull();
  });

  it("a leak's run starts on the first day its own window turned bad, and that day stays put while it stays bad", () => {
    // leaky every day from 11-01: the 5th finished refill (TRAILER_LEAK_MIN_FINISHED) is on 11-05, so 11-05 is the first bad day
    const rows = rowsFrom("2026-11-01", 40, () => leaky);
    expect(trailerAirStanding("tr-1", rows, "2026-11-20").leakSince).toBe("2026-11-05");
    expect(trailerAirStanding("tr-1", rows, "2026-12-10").leakSince).toBe("2026-11-05");
  });

  it("a trailer that clears and goes bad again gets a new run, so a closed case is not the same signal", () => {
    const rows = [...rowsFrom("2026-11-01", 10, () => leaky), ...rowsFrom("2026-11-11", 20, () => ({ ...quiet, litHookups: 1, refillsFinishedMin: [2] })), ...rowsFrom("2026-12-01", 10, () => leaky)];
    const before = trailerAirStanding("tr-1", rows, "2026-11-10");
    const after = trailerAirStanding("tr-1", rows, "2026-12-10");
    expect(before.leakSince).toBe("2026-11-05");
    // 12-08's window (11-25 … 12-08) is six 2-minute days and eight 40-minute ones: its median is 40, 12-07's is 2
    expect(after.leakSince).toBe("2026-12-08");
  });

  it("'refill never finishes' has its own run, and rows after the day are ignored", () => {
    const rows = rowsFrom("2026-11-01", 30, () => cutShort);
    const st = trailerAirStanding("tr-1", rows, "2026-11-20");
    expect(st).toMatchObject({ leakSince: null, refillNeverFinishesSince: "2026-11-10", asOfDay: "2026-11-20" });
    expect(st.verdict.days).toBe(14);
  });

  it("no rows on or before the day is no verdict and no run", () => {
    expect(trailerAirStanding("tr-1", rowsFrom("2026-12-01", 3, () => leaky), "2026-11-30")).toMatchObject({ verdict: { days: 0, leak: false }, leakSince: null, refillNeverFinishesSince: null });
  });
});
