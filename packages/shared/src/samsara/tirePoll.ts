/**
 * One truck's tire poll (ORC-T1 v2, T1-6): the newest readings in, the truck's next stored state and its signal
 * episodes out. Pure — the collector (`tireSignalFeed.ts`), the replay over Samsara's history (T1-7) and the tests
 * fold a truck exactly the same way. Built from the contract's two halves: `tireSignal.ts` (one position) and
 * `tireFrame.ts` (the truck around it).
 *
 * The order inside one poll, and why:
 * 1. Fold each position's new reading with the slope prior of THIS truck's learned tires, then the fleet's (§1 rule 4).
 * 2. Compare the truck's frame before and after: positions that traded pressure and temperature are a swap, kept
 *    TIRE_SWAP_HOLD_MS, and their episodes are the PAIR's (rule 5).
 * 3. Signals per position, then against the truck's other tires (common mode, measured: weather moves every tire).
 * 4. Evidence for the encoding from a flat, never weakening stronger evidence (rule 3).
 * 5. Episodes: what is true now opens or continues; what was open and is no longer true ends — but only when the
 *    truck reported this poll. A parked truck sends nothing, and silence proves nothing.
 *
 * These episodes are RECORDS. What a driver is told, and when, is the playbook's (T1-8), on its own bands.
 */
import {
  activeSwaps,
  encodingFromFlatState,
  excessOverTruck,
  findSwaps,
  isHotWheel,
  isSlowLeak,
  nextUsualExcess,
  relativeToTruck,
  relativeTrend,
  slopePrior,
  type TireFramePoint,
} from "./tireFrame.js";
import { tireSignalKey, type TireSignalEpisode, type TireSignalKind, type TireTruckState } from "./tireStateSchema.js";
import { EMPTY_SENSOR_STATE, foldTireSensor, ownSlope, TIRE_FLAT_CONFIRM_COUNT, tireSignals, type TireSensorState, type TireSignals } from "./tireSignal.js";

/** Air loss against the truck at which an `air_loss` episode is recorded… */
export const TIRE_AIR_LOSS_RECORD = 0.1;
/** …and below which it ends (hysteresis: a tire hovering at the line is one episode, not twenty). */
export const TIRE_AIR_LOSS_END = 0.05;
/** A dead sensor's episode ends only after the sensor has answered again for this long. */
export const TIRE_DEAD_SENSOR_CLEAR_MS = 24 * 3_600_000;
/** A position's temperature belongs to the truck's current frame if read within this of the truck's newest reading. */
export const TIRE_FRAME_WINDOW_MS = 15 * 60_000;

export interface TirePollReading {
  position: string;
  kpa: number;
  tempC: number | null;
  at: string;
}

export interface TireTruckPollInput {
  vehicleId: string;
  /** The stored truck row, or null for a truck reporting tires for the first time. */
  truck: TireTruckState | null;
  /** The encoding in force this poll (stored, after fleet inheritance — `inheritEncodings`). */
  encoding: TireTruckState["encoding"];
  sensors: ReadonlyMap<string, TireSensorState>;
  /** This truck's open episodes. */
  open: readonly TireSignalEpisode[];
  readings: readonly TirePollReading[];
  baro: { kpa: number; at: string } | null;
  /** Every learned slope in the fleet (null where not learned), for the prior. */
  fleetSlopes: readonly (number | null)[];
}

export type NewTireEpisode = Omit<TireSignalEpisode, "id">;

export interface TireTruckPollResult {
  /** Positions whose state moved (a new reading was folded). */
  sensors: Map<string, TireSensorState>;
  truck: TireTruckState;
  opened: NewTireEpisode[];
  changed: TireSignalEpisode[];
  /** Each position's signals after the poll — what the replay and the playbook read. */
  signals: Map<string, TireSignals & { relAirLoss: number | null; commonModeChecked: boolean }>;
}

const ms = (iso: string) => Date.parse(iso);

function framePoint(s: TireSensorState): TireFramePoint | null {
  const last = s.recent[s.recent.length - 1];
  return last && s.lastTempC !== null && s.lastAt === last.at ? { correctedKpa: last.correctedKpa, tempC: s.lastTempC, at: last.at } : null;
}

/** The truck's frame: positions whose newest corrected reading is within TIRE_FRAME_WINDOW_MS of `atMs`. */
function frameOf(sensors: ReadonlyMap<string, TireSensorState>, atMs: number): Map<string, TireFramePoint> {
  const out = new Map<string, TireFramePoint>();
  for (const [p, s] of sensors) {
    const f = framePoint(s);
    if (f && Math.abs(ms(f.at) - atMs) <= TIRE_FRAME_WINDOW_MS) out.set(p, f);
  }
  return out;
}

interface Wanted {
  kind: TireSignalKind;
  positions: string[];
  peak: number | null;
  detail: Record<string, unknown>;
}

/** Worse = lower for a flat's kPa and a leak's (negative) rate, higher for the rest. */
const worse = (kind: TireSignalKind, a: number | null, b: number | null): number | null =>
  a === null ? b : b === null ? a : kind === "flat" || kind === "slow_leak" ? Math.min(a, b) : Math.max(a, b);

export function foldTruckPoll(input: TireTruckPollInput): TireTruckPollResult {
  const sensors = new Map(input.sensors);
  const moved = new Map<string, TireSensorState>();
  const readings = [...input.readings].filter((r) => Number.isFinite(ms(r.at))).sort((a, b) => ms(a.at) - ms(b.at));
  const newestMs = readings.length ? ms(readings[readings.length - 1]!.at) : null;
  // Each position's newest point before this poll; `findSwaps` itself refuses a pair of points too far apart.
  const before = new Map([...sensors].flatMap(([p, s]) => (framePoint(s) ? [[p, framePoint(s)!] as const] : [])));

  // 1. Fold.
  const prior = slopePrior([...sensors.values()].map((s) => ownSlope(s.slope)), input.fleetSlopes);
  for (const r of readings) {
    const was = sensors.get(r.position) ?? EMPTY_SENSOR_STATE;
    const next = foldTireSensor(was, { kpa: r.kpa, tempC: r.tempC, at: r.at }, { priorSlope: prior, baroKpa: input.baro?.kpa ?? null });
    if (next !== was) {
      sensors.set(r.position, next);
      moved.set(r.position, next);
    }
  }
  const reported = moved.size > 0;
  const lastAt = newestMs === null ? null : new Date(newestMs).toISOString();

  const truck: TireTruckState = {
    vehicleId: input.vehicleId,
    encoding: input.truck?.encoding ?? "unknown",
    encodingSource: input.truck?.encodingSource ?? "none",
    encodingProvenAt: input.truck?.encodingProvenAt ?? null,
    baroKpa: input.baro?.kpa ?? input.truck?.baroKpa ?? null,
    baroAt: input.baro?.at ?? input.truck?.baroAt ?? null,
    swaps: { ...(input.truck?.swaps ?? {}) },
    usualExcess: { ...(input.truck?.usualExcess ?? {}) },
  };

  // 2. Swaps, between the frame before this poll and the frame now.
  const now = newestMs === null ? new Map<string, TireFramePoint>() : frameOf(sensors, newestMs);
  if (reported && lastAt) for (const [a, b] of findSwaps(before, now)) truck.swaps[`${a}|${b}`] = lastAt;
  if (lastAt) for (const [k, at] of Object.entries(truck.swaps)) if (!activeSwaps({ [k]: at }, lastAt).length) delete truck.swaps[k];
  const pairs = lastAt ? activeSwaps(truck.swaps, lastAt) : [];
  const unitOf = (p: string): string[] => [...(pairs.find((x) => x.includes(p)) ?? [p])].sort();

  // 3. Signals, own and against the truck.
  const own = new Map([...sensors].map(([p, s]) => [p, tireSignals(s, input.encoding, truck.baroKpa)]));
  const rel = relativeToTruck(new Map([...own].map(([p, g]) => [p, g.airLoss])));
  const rings = new Map([...sensors].map(([p, s]) => [p, s.ring]));
  const signals: TireTruckPollResult["signals"] = new Map();
  for (const [p, g] of own) signals.set(p, { ...g, relAirLoss: rel.get(p) ?? null, commonModeChecked: rel.get(p) != null });

  // 4. Encoding evidence from a flat: observed_flat beats same_model and none, never a person's tire check.
  if (truck.encodingSource !== "tire_check" && truck.encodingSource !== "observed_flat") {
    for (const s of moved.values()) {
      const proven = encodingFromFlatState(s, truck.baroKpa);
      if (proven && lastAt) {
        // The evidence is the truck's from the next poll on; this poll's signals were judged on what was known.
        truck.encoding = proven;
        truck.encodingSource = "observed_flat";
        truck.encodingProvenAt = lastAt;
        break;
      }
    }
  }

  // 5. What is true now — and what a real measurement now says is NOT true (`refuted`). An open episode ends only
  // when refuted: a dropout or a quiet poll says nothing about a tire (replay 2026-12-06: dropouts between a flat's
  // readings ended and reopened 800's flat six times in four days).
  const wanted: Wanted[] = [];
  const refuted = new Set<string>();
  const openByKey = new Map(input.open.map((e) => [tireSignalKey(e.kind, e.positions), e]));
  const isOpen = (kind: TireSignalKind, positions: string[]) => openByKey.has(tireSignalKey(kind, positions));
  for (const [p, g] of signals) {
    const positions = unitOf(p);
    const s = sensors.get(p)!;
    const facts = { encoding: input.encoding, ready: g.ready, commonModeChecked: g.commonModeChecked, pair: positions.length > 1 };
    const live = moved.has(p) && s.dropoutCount === 0; // this poll brought a real reading of this tire
    const measuredSince = (iso: string) => s.recent.filter((x) => x.at > iso).length;
    const refute = (kind: TireSignalKind, yes: boolean) => {
      const ep = openByKey.get(tireSignalKey(kind, positions));
      if (ep && live && yes) refuted.add(tireSignalKey(kind, positions));
    };
    const epAt = (kind: TireSignalKind) => openByKey.get(tireSignalKey(kind, positions))?.lastAt ?? "";
    // A flat or a dead sensor is over after TIRE_FLAT_CONFIRM_COUNT ordinary readings since it was last true.
    refute("flat", s.flatCount === 0 && measuredSince(epAt("flat")) >= TIRE_FLAT_CONFIRM_COUNT);
    // A dead sensor is over only once it has answered for TIRE_DEAD_SENSOR_CLEAR_MS: a sensor that dies every night and
    // answers by day (835's right steer, replay 2026-12-06: 17 episodes in a month) is one intermittent sensor for the
    // shop, not seventeen.
    const deadAt = epAt("dead_sensor");
    refute("dead_sensor", !!deadAt && s.lastAt !== null && Date.parse(s.lastAt) - Date.parse(deadAt) >= TIRE_DEAD_SENSOR_CLEAR_MS && measuredSince(deadAt) + (s.flatSince && s.flatSince > deadAt ? s.flatCount : 0) >= TIRE_FLAT_CONFIRM_COUNT);
    if (g.status === "flat" && g.flatConfirmed) wanted.push({ kind: "flat", positions, peak: s.lastKpa, detail: { ...facts, tempC: s.lastTempC } });
    if (g.status === "dead_sensor") wanted.push({ kind: "dead_sensor", positions, peak: null, detail: { ...facts, dropoutSince: s.dropoutSince } });
    const loss = g.relAirLoss ?? g.airLoss;
    const lossHolds = loss !== null && loss >= (isOpen("air_loss", positions) ? TIRE_AIR_LOSS_END : TIRE_AIR_LOSS_RECORD);
    if (g.status === "measuring" && lossHolds) {
      wanted.push({ kind: "air_loss", positions, peak: loss, detail: { ...facts, lossNow: loss, ownAirLoss: g.airLoss, gaugeNowKpa: g.gaugeNowKpa, gaugeUsualKpa: g.gaugeUsualKpa } });
    }
    // Air loss is over when measured back above the line, or when it went on to a flat (the flat's episode carries it).
    refute("air_loss", (g.status === "measuring" && loss !== null && !lossHolds) || (g.status === "flat" && g.flatConfirmed));
    const trend = relativeTrend(rings, p);
    if (isSlowLeak(trend)) wanted.push({ kind: "slow_leak", positions, peak: trend!.kpaPerDay, detail: { ...facts, r2: trend!.r2, dropKpa: trend!.dropKpa, days: trend!.days } });
    refute("slow_leak", trend !== null && !isSlowLeak(trend));
  }
  for (const p of now.keys()) {
    const excess = excessOverTruck(p, now);
    if (excess === null) continue;
    const usual = truck.usualExcess[p] ?? null;
    if (isHotWheel(excess, usual)) wanted.push({ kind: "hot_wheel", positions: [p], peak: excess - usual!, detail: { excessC: excess, usualC: usual } });
    else if (moved.has(p)) {
      truck.usualExcess[p] = Math.round(nextUsualExcess(usual, excess) * 100) / 100;
      refuted.add(tireSignalKey("hot_wheel", [p]));
    }
  }

  // 6. Episodes: open, continue, end.
  const opened: NewTireEpisode[] = [];
  const changed: TireSignalEpisode[] = [];
  const seen = new Set<string>();
  for (const w of wanted) {
    const key = tireSignalKey(w.kind, w.positions);
    if (seen.has(key)) continue; // both tires of a pair name the same episode; the first is enough
    seen.add(key);
    const ep = openByKey.get(key);
    const at = lastAt ?? ep?.lastAt;
    if (!at) continue;
    if (ep) {
      if (reported) changed.push({ ...ep, lastAt: at, peak: worse(w.kind, ep.peak, w.peak), detail: w.detail });
    } else if (reported) {
      opened.push({ vehicleId: input.vehicleId, positions: w.positions, kind: w.kind, startedAt: at, lastAt: at, endedAt: null, peak: w.peak, detail: w.detail });
    }
  }
  if (reported && lastAt) {
    for (const [key, ep] of openByKey) if (!seen.has(key) && refuted.has(key)) changed.push({ ...ep, endedAt: lastAt < ep.startedAt ? ep.startedAt : lastAt });
  }

  return { sensors: moved, truck, opened, changed, signals };
}
