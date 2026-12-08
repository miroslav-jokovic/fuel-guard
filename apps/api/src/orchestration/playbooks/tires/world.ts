// The tire playbooks' facts (ORC-P3; trucks from ORC-T1 v2 T1-8): the tire data contract's signal episodes and the
// warning desk's ATIS lamps, read through the samsara module's exported reads; the shop's tire jobs through
// fleetpal's; the trucks, trailers and drivers through the roster's; the carrier's name through org's. No table is
// named here (orchestration/, P1.8).
//
// ── ONE READ PER ORG PER TICK, NOT ONE PER RUN ──────────────────────────────────────────────────────
// Idling's reasoning (idling/world.ts): the runner asks for one run's facts at a time, and ten low tires would be
// ten reads of the same 700 rows. So each world is read once per org and kept WORLD_TTL_MS — less than the
// runner's 30-second tick, so each tick reads afresh. Facts are dated by the reading's own time (D-ORC6), so a
// world a few seconds old is judged exactly as one read this instant.
//
// ── ITS OWN RECORD OF WHAT IT TOLD ──────────────────────────────────────────────────────────────────
// Which bands a driver was already told about, per episode, comes from the playbook's own `would_act`/`acted`
// steps (`recentActs`), never from a message table: in Watch nothing is sent, and the decision is what is judged.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isTireJobText,
  TIRE_BANDS,
  TIRE_JOB_BEFORE_MS,
  tiresPlaybook,
  TIRES_RUN_KINDS,
  trailerTiresPlaybook,
  type TireBand,
  type TireEncoding,
  type TireEncodingSource,
  type TireSignalEpisode,
  type TrailerTruckFrom,
} from "@silvicom/shared";
import type { OpsActRecord, OpsStore } from "../../../modules/ops/index.js";
import { getCarrierIdentity } from "../../../modules/org/index.js";
import { readFleetIdentities, readSamsaraSubjects } from "../../../modules/roster/index.js";
import { readWorkOrdersOnUnits } from "../../../modules/fleetpal/index.js";
import { readAtisLampEpisodes, readTireSignals, type StoredWarning } from "../../../modules/samsara/index.js";

export const WORLD_TTL_MS = 20_000;
/** An episode that ended this long ago is still read, so a run that has not been claimed since can resolve. */
const ENDED_LOOKBACK_MS = 24 * 3_600_000;
/** The own record reaches back as far as an episode plausibly lasts (a chronic low tire may stay open for days). */
const OWN_RECORD_MS = 14 * 86_400_000;

export const tireSubjectId = (vehicleId: string, position: string) => `${vehicleId}:${position}`;

/** Bands decided per episode (`sourceId`), from the playbook's own steps. */
export function toldBands(acts: readonly OpsActRecord[]): Map<string, TireBand[]> {
  const out = new Map<string, TireBand[]>();
  for (const a of acts) {
    if (!a.sourceId || !(TIRE_BANDS as readonly string[]).includes(a.stepKey)) continue;
    out.set(a.sourceId, [...(out.get(a.sourceId) ?? []), a.stepKey as TireBand]);
  }
  return out;
}

export interface TiresWorld {
  carrier: string;
  /** Flat and air-loss episodes, open or ended in the last day, by id. */
  episodes: Map<string, TireSignalEpisode>;
  /** Each position's newest reading, by `tireSubjectId`. */
  readings: Map<string, { kpa: number; at: string }>;
  /** How many positions each truck reports on each axle (2 = singles, 4 = duals), for the position's name. */
  axleTires: Map<string, Map<number, number>>;
  encodings: Map<string, { encoding: TireEncoding; encodingSource: TireEncodingSource }>;
  /**
   * When each FleetPal tire job was opened, by truck — read only for trucks with an open signal (the `tire_job` hold),
   * from TIRE_JOB_BEFORE_MS before the earliest. A failed read fails the world, as every read here does: the tick is tried
   * again, and no flat is judged on a shop record nobody could read.
   */
  tireJobs: Map<string, string[]>;
  trucks: Map<string, { unitNumber: string; driverId: string | null }>;
  told: Map<string, TireBand[]>;
}
export type ReadTiresWorld = (orgId: string, now: Date) => Promise<TiresWorld>;

export interface TrailerTiresWorld {
  carrier: string;
  /** When the lamps were last read successfully; null = never. */
  checkedAt: string | null;
  lamps: Map<string, StoredWarning>;
  /** By Samsara trailer id: the roster's trailer and the truck it is paired with. */
  trailers: Map<string, { id: string; unitNumber: string; vehicleId: string | null }>;
  trucks: Map<string, { unitNumber: string; driverId: string | null }>;
  /** Samsara vehicle id → roster truck id, for the trucks the lamps' recorded haulers name (Q-BD2). */
  trucksBySamsaraId: Map<string, string>;
  told: Map<string, TireBand[]>;
}
export type ReadTrailerTiresWorld = (orgId: string, now: Date) => Promise<TrailerTiresWorld>;

/** Memoised per org for WORLD_TTL_MS; a failed read is not kept, so the next run asks again. */
function memoised<W>(read: (orgId: string, now: Date) => Promise<W>): (orgId: string, now: Date) => Promise<W> {
  const memo = new Map<string, { at: number; world: Promise<W> }>();
  return (orgId, now) => {
    const hit = memo.get(orgId);
    if (hit && now.getTime() - hit.at < WORLD_TTL_MS) return hit.world;
    const world = read(orgId, now);
    memo.set(orgId, { at: now.getTime(), world });
    world.catch(() => memo.delete(orgId));
    return world;
  };
}

async function carrierName(admin: SupabaseClient, orgId: string): Promise<string> {
  const c = await getCarrierIdentity(admin, orgId);
  return c && "name" in c ? c.name : "";
}

/**
 * When the shop opened a tire job on each of these trucks, between `fromIso` and `toIso`: FleetPal orders on the truck
 * with a job `isTireJobText` reads as tire work (one rule for the `tires` hold, the replay's labels and the shop
 * hand-off's "dead after a tire job", D-RW44). The `tires` world reads it for its `tire_job` hold; the repair worker's
 * tire detector (RW-R1t) reads it for `truckDeadSensorHandoffs` — one reader, not a copy per caller.
 */
export async function readTruckTireJobs(
  admin: SupabaseClient,
  orgId: string,
  vehicleIds: readonly string[],
  fromIso: string,
  toIso: string,
): Promise<Map<string, string[]>> {
  if (!vehicleIds.length) return new Map();
  const wo = await readWorkOrdersOnUnits(admin, orgId, { vehicleIds: [...new Set(vehicleIds)], trailerIds: [] }, fromIso, toIso);
  const out = new Map<string, string[]>();
  for (const o of wo.orders) {
    // Names and descriptions are read one by one, not zipped: `readWorkOrdersOnUnits` drops a job with no name from
    // `jobs` but keeps its description, so the two lists need not line up, and a nameless job's "replaced TPMS" counts.
    if (!o.vehicleId || ![...o.jobs, ...o.jobDescriptions].some((t) => t !== null && isTireJobText(t))) continue;
    out.set(o.vehicleId, [...(out.get(o.vehicleId) ?? []), o.openedAt]);
  }
  return out;
}

/** The shop's tire jobs on the trucks with an open signal, opened from a day before the earliest of those signals. */
function tireJobsFor(admin: SupabaseClient, orgId: string, episodes: readonly TireSignalEpisode[], now: Date): Promise<Map<string, string[]>> {
  const live = episodes.filter((e) => e.endedAt === null);
  if (!live.length) return Promise.resolve(new Map());
  const from = new Date(Math.min(...live.map((e) => Date.parse(e.startedAt))) - TIRE_JOB_BEFORE_MS).toISOString();
  return readTruckTireJobs(admin, orgId, live.map((e) => e.vehicleId), from, new Date(now.getTime() + 60_000).toISOString());
}

export function tiresWorldReader(admin: SupabaseClient, store: OpsStore): ReadTiresWorld {
  return memoised(async (orgId, now) => {
    const since = (ms: number) => new Date(now.getTime() - ms).toISOString();
    const [signals, fleet, carrier, acts] = await Promise.all([
      readTireSignals(admin, orgId, TIRES_RUN_KINDS, since(ENDED_LOOKBACK_MS)),
      readFleetIdentities(admin, orgId),
      carrierName(admin, orgId),
      store.recentActs(orgId, tiresPlaybook.key, ["would_act", "acted"], since(OWN_RECORD_MS)),
    ]);
    const axleTires = new Map<string, Map<number, number>>();
    const readings = new Map<string, { kpa: number; at: string }>();
    for (const p of signals.positions) {
      const axle = Number(/^axle(\d)/.exec(p.position)?.[1] ?? 0);
      const m = axleTires.get(p.vehicleId) ?? new Map<number, number>();
      m.set(axle, (m.get(axle) ?? 0) + 1);
      axleTires.set(p.vehicleId, m);
      if (p.lastKpa !== null && p.lastAt) readings.set(tireSubjectId(p.vehicleId, p.position), { kpa: p.lastKpa, at: p.lastAt });
    }
    const trucks = new Map([...fleet.byVehicleId.values()].map((t) => [t.vehicleId, { unitNumber: t.unitNumber, driverId: t.driver?.id ?? null }]));
    return {
      carrier,
      episodes: new Map(signals.episodes.map((e) => [e.id, e])),
      readings,
      axleTires,
      encodings: signals.encodings,
      tireJobs: await tireJobsFor(admin, orgId, signals.episodes, now),
      trucks,
      told: toldBands(acts),
    };
  });
}

export function trailerTiresWorldReader(admin: SupabaseClient, store: OpsStore): ReadTrailerTiresWorld {
  return memoised(async (orgId, now) => {
    const since = (ms: number) => new Date(now.getTime() - ms).toISOString();
    const [{ checkedAt, episodes }, carrier, acts] = await Promise.all([
      readAtisLampEpisodes(admin, orgId, since(ENDED_LOOKBACK_MS)),
      carrierName(admin, orgId),
      store.recentActs(orgId, trailerTiresPlaybook.key, ["would_act", "acted"], since(OWN_RECORD_MS)),
    ]);
    const trailerIds = episodes.map((e) => e.trailerSamsaraId).filter((id): id is string => !!id);
    // The lamps' recorded haulers (`vehicle_samsara_id`, stamped by the desk's hauler pass) are read beside the
    // trailers' pairings, so `lampTruck` can prefer the hauler (Q-BD2, T1-9).
    const haulerIds = episodes.map((e) => e.vehicleSamsaraId).filter((id): id is string => !!id);
    const subjects = await readSamsaraSubjects(admin, orgId, { vehicleSamsaraIds: haulerIds, trailerSamsaraIds: trailerIds, driverSamsaraIds: [] });
    return {
      carrier,
      checkedAt,
      lamps: new Map(episodes.map((e) => [e.id, e])),
      trailers: subjects.trailersBySamsaraId,
      trucks: new Map([...subjects.trucksById.values()].map((t) => [t.id, { unitNumber: t.unitNumber, driverId: t.driverId }])),
      trucksBySamsaraId: new Map([...subjects.trucksBySamsaraId].map(([sid, t]) => [sid, t.id])),
      told: toldBands(acts),
    };
  });
}

/**
 * The truck a lit lamp's run is about, and where that came from (Q-BD2, ORC-T1 v2 step T1-9). Measured 2026-12-06:
 * the desk's recorded hauler answered 102 of 102 lamps on ≥ 10 min and agreed with McLeod 47 of 47, while the GPS
 * pairing (`trailers.assigned_vehicle_id`) missed 11 of 88 on 12-04 when it went stale. So:
 * - the hauler, once the desk has answered it (it asks only after the lamp's window has passed, ~30 min);
 * - `parked` when it answered and no truck moved with the trailer — nobody is pulling it, nobody is texted;
 * - the pairing before the hauler is answered, said so in the facts (`truckFrom: "pairing"`).
 */
export function lampTruck(
  lamp: Pick<StoredWarning, "trailerSamsaraId" | "vehicleSamsaraId" | "detail">,
  w: Pick<TrailerTiresWorld, "trailers" | "trucksBySamsaraId">,
): { vehicleId: string | null; from: TrailerTruckFrom } {
  if (lamp.vehicleSamsaraId) return { vehicleId: w.trucksBySamsaraId.get(lamp.vehicleSamsaraId) ?? null, from: "hauler" };
  const hauler = lamp.detail?.hauler as { found?: boolean } | undefined;
  if (hauler && hauler.found === false) return { vehicleId: null, from: "parked" };
  const paired = lamp.trailerSamsaraId ? w.trailers.get(lamp.trailerSamsaraId)?.vehicleId ?? null : null;
  return { vehicleId: paired, from: "pairing" };
}
