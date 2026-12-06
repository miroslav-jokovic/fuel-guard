// The tire playbooks' facts (ORC-P3): what the TPMS poll keeps and what the warning desk folded from the ATIS lamps,
// read through the samsara module's exported reads; the trucks, trailers and drivers through the roster's; the
// carrier's name through org's. No table is named here (orchestration/, P1.8).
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
import { TIRE_BANDS, tiresPlaybook, trailerTiresPlaybook, type TireBand, type TrailerTruckFrom } from "@silvicom/shared";
import type { OpsActRecord, OpsStore } from "../../../modules/ops/index.js";
import { getCarrierIdentity } from "../../../modules/org/index.js";
import { readFleetIdentities, readSamsaraSubjects } from "../../../modules/roster/index.js";
import { readAtisLampEpisodes, readTireEpisodes, readTirePositions, type StoredWarning, type TireEpisodeRead, type TirePositionRead } from "../../../modules/samsara/index.js";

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
  episodes: Map<string, TireEpisodeRead>;
  /** Each position's state, by `tireSubjectId`. */
  positions: Map<string, TirePositionRead["state"]>;
  /** How many positions each truck reports on each axle (2 = singles, 4 = duals), for the position's name. */
  axleTires: Map<string, Map<number, number>>;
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

export function tiresWorldReader(admin: SupabaseClient, store: OpsStore): ReadTiresWorld {
  return memoised(async (orgId, now) => {
    const since = (ms: number) => new Date(now.getTime() - ms).toISOString();
    const [positions, episodes, fleet, carrier, acts] = await Promise.all([
      readTirePositions(admin, orgId),
      readTireEpisodes(admin, orgId, since(ENDED_LOOKBACK_MS)),
      readFleetIdentities(admin, orgId),
      carrierName(admin, orgId),
      store.recentActs(orgId, tiresPlaybook.key, ["would_act", "acted"], since(OWN_RECORD_MS)),
    ]);
    const axleTires = new Map<string, Map<number, number>>();
    for (const p of positions) {
      const axle = Number(/^axle(\d)/.exec(p.position)?.[1] ?? 0);
      const m = axleTires.get(p.vehicleId) ?? new Map<number, number>();
      m.set(axle, (m.get(axle) ?? 0) + 1);
      axleTires.set(p.vehicleId, m);
    }
    const trucks = new Map([...fleet.byVehicleId.values()].map((t) => [t.vehicleId, { unitNumber: t.unitNumber, driverId: t.driver?.id ?? null }]));
    return {
      carrier,
      episodes: new Map(episodes.map((e) => [e.id, e])),
      positions: new Map(positions.map((p) => [tireSubjectId(p.vehicleId, p.position), p.state])),
      axleTires,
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
