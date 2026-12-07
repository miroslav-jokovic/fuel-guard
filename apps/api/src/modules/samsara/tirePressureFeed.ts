/**
 * Truck tire pressure (OPERATIONS-ORCHESTRATOR-PLAN D-ORC21.2, step ORC-P3): the TPMS poll, and the reads the
 * `tires` playbook makes of what it keeps. Owns `tire_pressure_baselines` and `tire_pressure_episodes` (0720).
 *
 * ── WHAT A POLL DOES ─────────────────────────────────────────────────────────────────────────────────────
 * `GET /readings/latest` for every tire reading id (`TIRE_POSITIONS`, five per request — Samsara answers 400 above
 * five), through `samsaraFetch`, so the per-token cadence and the shared read governor (D-ORC16, Q-ORC20 / 0708)
 * pace it like every other read. Each reading is folded onto its position's state by `foldTireReadings`
 * (@silvicom/shared, pure): the baseline, the run of lows that opens an episode, the run of in-band readings that
 * ends one, and the run of dropouts that marks a dead sensor. The raw readings are not stored (plan §9).
 *
 * ── NOT IN THE JOBS LEDGER ───────────────────────────────────────────────────────────────────────────────
 * The positions and HOS-clocks tiers' reasoning: a ledger row per five-minute poll is 288 rows a day per org to
 * record that a poll ran. The freshness stamp is the `tire_pressure` cursor's `updated_at`, written once at the
 * end of a poll that Samsara answered and whose writes landed — what `samsaraFeedHealth` reads for feed `tires`,
 * and what the `tires` playbook's breaker reads (D-ORC36).
 *
 * ── WRITES ───────────────────────────────────────────────────────────────────────────────────────────────
 * Only positions a NEW reading moved are written: a parked truck's sensor repeats its last reading on every poll,
 * and rewriting 700 rows to say nothing changed would be the 17,000-job-rows failure in another table. A baseline
 * row is always written whole (every column, keyed on its primary key — a full-row replace, never a partial
 * upsert, `lint:upserts`); an episode is inserted whole when it opens and updated by id after.
 *
 * Service role: the `.eq("org_id", …)` on every statement is the only tenant boundary.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  chunks,
  EMPTY_TIRE_STATE,
  foldTireReadings,
  TIRE_POSITIONS,
  tirePositionOf,
  tireReadingId,
  type TireBand,
  type TireEpisode,
  type TirePositionState,
} from "@silvicom/shared";
import type { Env } from "../../env.js";
import { loadSamsaraToken } from "./lib/samsaraToken.js";
import { samsaraFetch } from "./lib/samsaraHttp.js";
import { persistFeedCursorQuietly } from "./lib/feedCursor.js";
import { orgsToSync, startTier } from "./lib/tierRunner.js";
import { NoSamsaraTokenError } from "./samsaraVehicleSync.js";
import { syncTireSignals, type TireSignalSyncResult } from "./tireSignalFeed.js";

/** The cursor whose `updated_at` is this feed's freshness stamp (feed `tires`, samsaraFeedHealth.ts). */
export const TIRE_PRESSURE_FEED = "tire_pressure";
/** Samsara's cap on reading ids per `/readings/latest` request (it answers 400 "Limit is 5" above it, 2026-12-03). */
export const TIRE_READING_IDS_PER_REQUEST = 5;
const MAX_PAGES = 50;
const BATCH = 500;

export interface TireReadingRow {
  entityId: string;
  position: string;
  kpa: number;
  at: string;
}

/** One reading as `/readings/latest` answers it: the reading id, the Samsara entity (vehicle), its value and time. */
export interface LatestReading {
  readingId: string;
  entityId: string;
  value: number;
  at: string;
}

/**
 * The newest value of each reading id for every asset, TIRE_READING_IDS_PER_REQUEST ids a request, paged. Read-only.
 * Shared by the 0720 fold (pressure) and the T1-6 contract fold (pressure, temperature and the barometer).
 */
export async function fetchLatestReadings(env: Env, token: string, readingIds: readonly string[], fetchImpl?: typeof fetch): Promise<LatestReading[]> {
  const out: LatestReading[] = [];
  for (let i = 0; i < readingIds.length; i += TIRE_READING_IDS_PER_REQUEST) {
    const ids = readingIds.slice(i, i + TIRE_READING_IDS_PER_REQUEST);
    let after: string | undefined;
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw new Error(`Samsara /readings/latest: more than ${MAX_PAGES} pages — refusing a partial read`);
      const url = new URL("/readings/latest", env.SAMSARA_API_URL);
      url.searchParams.set("readingIds", ids.join(","));
      url.searchParams.set("entityType", "asset");
      if (after) url.searchParams.set("after", after);
      const res = await samsaraFetch(env, token, url, { fetchImpl });
      if (!res.ok) throw new Error(`Samsara /readings/latest answered ${res.status}`);
      const json = (await res.json()) as { data?: unknown[]; pagination?: { endCursor?: string; hasNextPage?: boolean } };
      for (const raw of json.data ?? []) {
        const r = raw as { readingId?: unknown; entityId?: unknown; value?: unknown; happenedAtTime?: unknown };
        if (typeof r.readingId !== "string" || typeof r.entityId !== "string" || typeof r.value !== "number" || typeof r.happenedAtTime !== "string") continue;
        const t = Date.parse(r.happenedAtTime);
        if (!Number.isFinite(t) || !Number.isFinite(r.value)) continue;
        out.push({ readingId: r.readingId, entityId: r.entityId, value: r.value, at: new Date(t).toISOString() });
      }
      if (!json.pagination?.hasNextPage || !json.pagination.endCursor) break;
      after = json.pagination.endCursor;
    }
  }
  return out;
}

/** Every truck's newest reading of every tire position. Read-only. */
export async function fetchLatestTireReadings(env: Env, token: string, fetchImpl?: typeof fetch): Promise<TireReadingRow[]> {
  const rows = await fetchLatestReadings(env, token, TIRE_POSITIONS.map(tireReadingId), fetchImpl);
  return rows.flatMap((r) => {
    const position = tirePositionOf(r.readingId);
    return position ? [{ entityId: r.entityId, position, kpa: r.value, at: r.at }] : [];
  });
}

type BaselineRow = {
  vehicle_id: string;
  position: string;
  baseline_kpa: number | string | null;
  samples: number;
  last_kpa: number | string | null;
  last_at: string | null;
  last_healthy_at: string | null;
  dropout_since: string | null;
  dropout_count: number;
  low_since: string | null;
  low_count: number;
  low_min_kpa: number | string | null;
  ok_since: string | null;
  ok_count: number;
};
type EpisodeRow = {
  id: string;
  vehicle_id: string;
  position: string;
  started_at: string;
  last_low_at: string;
  ended_at: string | null;
  min_kpa: number | string;
  baseline_kpa: number | string;
  severity: TireBand;
  low_count: number;
};

const num = (v: number | string | null): number | null => (v === null ? null : Number(v));
const iso = (v: string | null): string | null => (v ? new Date(Date.parse(v)).toISOString() : null);
const key = (vehicleId: string, position: string) => `${vehicleId}\u0000${position}`;

function stateOf(r: BaselineRow): TirePositionState {
  return {
    baselineKpa: num(r.baseline_kpa),
    samples: r.samples,
    lastKpa: num(r.last_kpa),
    lastAt: iso(r.last_at),
    lastHealthyAt: iso(r.last_healthy_at),
    dropoutSince: iso(r.dropout_since),
    dropoutCount: r.dropout_count,
    lowSince: iso(r.low_since),
    lowCount: r.low_count,
    lowMinKpa: num(r.low_min_kpa),
    okSince: iso(r.ok_since),
    okCount: r.ok_count,
  };
}

export function episodeOf(r: EpisodeRow): TireEpisode & { id: string; vehicleId: string; position: string } {
  return {
    id: r.id,
    vehicleId: r.vehicle_id,
    position: r.position,
    startedAt: iso(r.started_at)!,
    lastLowAt: iso(r.last_low_at)!,
    endedAt: iso(r.ended_at),
    minKpa: Number(r.min_kpa),
    baselineKpa: Number(r.baseline_kpa),
    band: r.severity,
    lowCount: r.low_count,
  };
}

const r2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);
function baselineRow(orgId: string, vehicleId: string, position: string, s: TirePositionState, now: string) {
  return {
    org_id: orgId,
    vehicle_id: vehicleId,
    position,
    baseline_kpa: r2(s.baselineKpa),
    samples: s.samples,
    last_kpa: r2(s.lastKpa),
    last_at: s.lastAt,
    last_healthy_at: s.lastHealthyAt,
    dropout_since: s.dropoutSince,
    dropout_count: s.dropoutCount,
    low_since: s.lowSince,
    low_count: s.lowCount,
    low_min_kpa: r2(s.lowMinKpa),
    ok_since: s.okSince,
    ok_count: s.okCount,
    updated_at: now,
  };
}
const episodeColumns = (e: TireEpisode, now: string) => ({
  started_at: e.startedAt,
  last_low_at: e.lastLowAt,
  ended_at: e.endedAt,
  min_kpa: r2(e.minKpa),
  baseline_kpa: r2(e.baselineKpa),
  severity: e.band,
  low_count: e.lowCount,
  updated_at: now,
});

export const BASELINE_COLUMNS =
  "vehicle_id, position, baseline_kpa, samples, last_kpa, last_at, last_healthy_at, dropout_since, dropout_count, low_since, low_count, low_min_kpa, ok_since, ok_count";
export const EPISODE_COLUMNS = "id, vehicle_id, position, started_at, last_low_at, ended_at, min_kpa, baseline_kpa, severity, low_count";

async function readState(admin: SupabaseClient, orgId: string): Promise<{ states: Map<string, TirePositionState>; open: Map<string, ReturnType<typeof episodeOf>> }> {
  const [b, e] = await Promise.all([
    admin.from("tire_pressure_baselines").select(BASELINE_COLUMNS).eq("org_id", orgId).limit(10_000),
    admin.from("tire_pressure_episodes").select(EPISODE_COLUMNS).eq("org_id", orgId).is("ended_at", null).limit(10_000),
  ]);
  if (b.error) throw new Error(`tire_pressure_baselines: ${b.error.message}`);
  if (e.error) throw new Error(`tire_pressure_episodes: ${e.error.message}`);
  return {
    states: new Map(((b.data ?? []) as BaselineRow[]).map((r) => [key(r.vehicle_id, r.position), stateOf(r)])),
    open: new Map(((e.data ?? []) as EpisodeRow[]).map((r) => [key(r.vehicle_id, r.position), episodeOf(r)])),
  };
}

async function vehiclesBySamsaraId(admin: SupabaseClient, orgId: string, samsaraIds: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const part of chunks([...new Set(samsaraIds)])) {
    const { data, error } = await admin.from("vehicles").select("id, samsara_vehicle_id").eq("org_id", orgId).in("samsara_vehicle_id", part).limit(1000);
    if (error) throw new Error(`vehicles: ${error.message}`);
    for (const v of (data ?? []) as { id: string; samsara_vehicle_id: string | null }[]) if (v.samsara_vehicle_id) out.set(v.samsara_vehicle_id, v.id);
  }
  return out;
}

export interface TirePressureSyncResult {
  readings: number;
  /** Readings of a Samsara vehicle the roster does not know: nothing to keep them against. */
  unmapped: number;
  positionsMoved: number;
  dropouts: number;
  opened: number;
  ended: number;
  /** The T1-6 contract fold that runs after this one on the same readings; `error` when it failed (this one stood). */
  signals?: TireSignalSyncResult | { error: string };
}

/** One poll for one org (header). */
export async function syncTirePressure(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  opts: { fetchImpl?: typeof fetch; tokenOverride?: string; now?: Date } = {},
): Promise<TirePressureSyncResult> {
  const token = opts.tokenOverride ?? (await loadSamsaraToken(admin, env, orgId));
  if (!token) throw new NoSamsaraTokenError();
  const now = (opts.now ?? new Date()).toISOString();
  const readings = await fetchLatestTireReadings(env, token, opts.fetchImpl);
  const vehicles = await vehiclesBySamsaraId(admin, orgId, readings.map((r) => r.entityId));
  const { states, open } = await readState(admin, orgId);

  const result: TirePressureSyncResult = { readings: readings.length, unmapped: 0, positionsMoved: 0, dropouts: 0, opened: 0, ended: 0 };
  const baselineWrites: ReturnType<typeof baselineRow>[] = [];
  const inserts: Array<Record<string, unknown>> = [];
  const updates: Array<{ id: string; cols: ReturnType<typeof episodeColumns> }> = [];
  for (const r of readings) {
    const vehicleId = vehicles.get(r.entityId);
    if (!vehicleId) {
      result.unmapped += 1;
      continue;
    }
    const k = key(vehicleId, r.position);
    const before = states.get(k) ?? EMPTY_TIRE_STATE;
    const out = foldTireReadings(before, open.get(k) ?? null, [{ kpa: r.kpa, at: r.at }]);
    if (out.state.lastAt === before.lastAt) continue; // the same reading as last poll: nothing moved
    states.set(k, out.state);
    if (out.open) open.set(k, { ...out.open, id: open.get(k)?.id ?? "", vehicleId, position: r.position });
    else open.delete(k);
    result.positionsMoved += 1;
    result.dropouts += out.dropouts;
    baselineWrites.push(baselineRow(orgId, vehicleId, r.position, out.state, now));
    for (const { episode, change } of out.episodes) {
      if (episode.endedAt) result.ended += 1;
      if (change === "opened") {
        result.opened += 1;
        inserts.push({ org_id: orgId, vehicle_id: vehicleId, position: r.position, ...episodeColumns(episode, now) });
      } else if (episode.id) updates.push({ id: episode.id, cols: episodeColumns(episode, now) });
    }
  }

  // Episodes first: a baseline that says "low run confirmed" must never be stored without the episode it opened.
  for (const u of updates) {
    const { error } = await admin.from("tire_pressure_episodes").update(u.cols).eq("org_id", orgId).eq("id", u.id);
    if (error) throw new Error(`tire_pressure_episodes update: ${error.message}`);
  }
  for (let i = 0; i < inserts.length; i += BATCH) {
    const { error } = await admin.from("tire_pressure_episodes").insert(inserts.slice(i, i + BATCH));
    if (error) throw new Error(`tire_pressure_episodes insert: ${error.message}`);
  }
  for (let i = 0; i < baselineWrites.length; i += BATCH) {
    const { error } = await admin.from("tire_pressure_baselines").upsert(baselineWrites.slice(i, i + BATCH), { onConflict: "org_id,vehicle_id,position" });
    if (error) throw new Error(`tire_pressure_baselines write: ${error.message}`);
  }
  await persistFeedCursorQuietly(admin, orgId, TIRE_PRESSURE_FEED, now);
  // ORC-T1 v2 (T1-6): the tire data contract's fold, beside this one until the playbook v2 that reads it is released.
  // Its own failure is reported, never thrown: the 0720 record and its freshness stamp stand on their own.
  try {
    result.signals = await syncTireSignals(admin, env, orgId, token, readings, { fetchImpl: opts.fetchImpl, now: opts.now });
  } catch (e) {
    result.signals = { error: e instanceof Error ? e.message : String(e) };
  }
  return result;
}

/**
 * Started by `startSamsaraScheduler` (lane `general`, one process fleet-wide). First poll at five minutes: the
 * deploy window can serve this code before 0720 exists, and a poll inside it fails and is repeated by the next.
 */
export function startTirePressureTier(env: Env): void {
  startTier(env, "tires", 300_000, env.SAMSARA_TIRES_SYNC_MINUTES * 60_000, async (admin) => {
    for (const orgId of await orgsToSync(admin, env)) {
      try {
        const r = await syncTirePressure(admin, env, orgId);
        if (r.opened > 0 || r.ended > 0) console.log(`[samsara-sched] tires org ${orgId}: ${r.opened} episode(s) opened, ${r.ended} ended, ${r.positionsMoved} position(s) moved`);
        const sig = r.signals;
        if (sig && "error" in sig) console.error(`[samsara-sched] tire signals failed for org ${orgId}: ${sig.error}`);
        else if (sig && (sig.opened > 0 || sig.ended > 0 || sig.invalidStates > 0)) {
          console.log(`[samsara-sched] tire signals org ${orgId}: ${sig.opened} opened, ${sig.ended} ended, ${sig.positionsMoved} moved on ${sig.trucks} truck(s), ${sig.invalidStates} invalid state(s)`);
        }
      } catch (e) {
        if (e instanceof NoSamsaraTokenError) continue; // an unconfigured org is not a failure
        console.error(`[samsara-sched] tires failed for org ${orgId}:`, e instanceof Error ? e.message : e);
      }
    }
  });
}
