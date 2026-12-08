/**
 * What the tire data contract keeps between polls (ORC-T1 v2, T1-5; migration 0729): each tire's fold state, each
 * truck's encoding / barometer / swaps, and the signal episodes. The tables are this collector's (D-ARC3); the
 * collector (T1-6) and the tire playbooks (T1-8) reach them only through here.
 *
 * - Every query is org-scoped: the API reads with the service role, which bypasses RLS.
 * - States are written WHOLE (every column, composite conflict key), so the upsert is an insert-or-replace of the
 *   row, never a column-group update (`lint:upserts`); an episode is inserted whole when it opens and updated by
 *   id after, as 0720's are.
 * - A stored fold state that does not pass the contract's schema restarts empty and is counted (`invalid`), not
 *   repaired (`tireStateSchema.ts`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  EMPTY_SENSOR_STATE,
  fetchAllPaged,
  parseTireSensorState,
  type TireEncoding,
  type TireEncodingSource,
  tireSignalKey,
  type TireSensorState,
  type TireSignalEpisode,
  type TireSignalKind,
  type TireTruckState,
} from "@silvicom/shared";

export interface TireStates {
  /** By `tireStateKey(vehicleId, position)`. */
  sensors: Map<string, TireSensorState>;
  /** Stored states that failed the contract's schema and restart empty. */
  invalid: number;
  trucks: Map<string, TireTruckState>;
  /** Open episodes by `tireEpisodeKey`. */
  open: Map<string, TireSignalEpisode>;
}

export const tireStateKey = (vehicleId: string, position: string): string => `${vehicleId}\u0000${position}`;
export const tireEpisodeKey = (vehicleId: string, kind: TireSignalKind, positions: readonly string[]): string =>
  `${vehicleId}\u0000${tireSignalKey(kind, positions)}`;

const BATCH = 500;
const iso = (v: unknown): string | null => (v ? new Date(Date.parse(String(v))).toISOString() : null);
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

export const SENSOR_COLUMNS = "vehicle_id, position, state";
export const TRUCK_COLUMNS = "vehicle_id, encoding, encoding_source, encoding_proven_at, baro_kpa, baro_at, swaps, usual_excess";
export const SIGNAL_COLUMNS = "id, vehicle_id, positions, kind, started_at, last_at, ended_at, peak, detail";

export function signalEpisodeOf(r: Record<string, unknown>): TireSignalEpisode {
  return {
    id: String(r.id),
    vehicleId: String(r.vehicle_id),
    positions: [...((r.positions as string[]) ?? [])].sort(),
    kind: r.kind as TireSignalKind,
    startedAt: iso(r.started_at)!,
    lastAt: iso(r.last_at)!,
    endedAt: iso(r.ended_at),
    peak: num(r.peak),
    detail: (r.detail as Record<string, unknown>) ?? {},
  };
}

/**
 * Every row of an org-scoped read, page by page. PostgREST caps a response at its `max-rows` (Supabase's default is
 * 1,000) whatever `.limit()` asks for, and truncation is not an error (audit P0-7, `efsCardMirror.ts`). Production on
 * 2026-12-08: 680 sensor rows for 68 trucks, so a single read would start dropping tires at about 100 trucks.
 */
export async function pagedRows(
  table: string,
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
): Promise<Array<Record<string, unknown>>> {
  try {
    return (await fetchAllPaged<unknown>(page)) as Array<Record<string, unknown>>;
  } catch (err) {
    throw new Error(`${table}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/** Everything the next poll folds onto, for one org. */
export async function loadTireStates(admin: SupabaseClient, orgId: string): Promise<TireStates> {
  // PAGED (header): a sensor missing from this read would fold from an empty state and be saved over its history.
  const [sRows, tRows, eRows] = await Promise.all([
    pagedRows("tire_sensor_states", (a, b) => admin.from("tire_sensor_states").select(SENSOR_COLUMNS).eq("org_id", orgId).order("vehicle_id").order("position").range(a, b)),
    pagedRows("tire_truck_states", (a, b) => admin.from("tire_truck_states").select(TRUCK_COLUMNS).eq("org_id", orgId).order("vehicle_id").range(a, b)),
    pagedRows("tire_signal_episodes", (a, b) => admin.from("tire_signal_episodes").select(SIGNAL_COLUMNS).eq("org_id", orgId).is("ended_at", null).order("id").range(a, b)),
  ]);

  const sensors = new Map<string, TireSensorState>();
  let invalid = 0;
  for (const r of sRows) {
    const state = parseTireSensorState(r.state);
    if (!state) invalid += 1;
    sensors.set(tireStateKey(String(r.vehicle_id), String(r.position)), state ?? EMPTY_SENSOR_STATE);
  }
  const trucks = new Map<string, TireTruckState>();
  for (const r of tRows) {
    trucks.set(String(r.vehicle_id), {
      vehicleId: String(r.vehicle_id),
      encoding: r.encoding as TireEncoding,
      encodingSource: r.encoding_source as TireEncodingSource,
      encodingProvenAt: iso(r.encoding_proven_at),
      baroKpa: num(r.baro_kpa),
      baroAt: iso(r.baro_at),
      swaps: (r.swaps as Record<string, string>) ?? {},
      usualExcess: (r.usual_excess as Record<string, number>) ?? {},
    });
  }
  const open = new Map<string, TireSignalEpisode>();
  for (const r of eRows) {
    const ep = signalEpisodeOf(r);
    open.set(tireEpisodeKey(ep.vehicleId, ep.kind, ep.positions), ep);
  }
  return { sensors, invalid, trucks, open };
}

export interface TireStateWrites {
  sensors: Array<{ vehicleId: string; position: string; state: TireSensorState }>;
  trucks: TireTruckState[];
  /** New episodes, whole; the database gives the id. */
  opened: Array<Omit<TireSignalEpisode, "id">>;
  /** Open episodes that moved (last_at / peak / detail) or ended. */
  changed: TireSignalEpisode[];
}

const r2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

/** One poll's writes for one org. Updates first, so an episode that ended frees its slot for one opening now. */
export async function saveTireStates(admin: SupabaseClient, orgId: string, w: TireStateWrites, nowIso: string): Promise<void> {
  for (const ep of w.changed) {
    const { error } = await admin
      .from("tire_signal_episodes")
      .update({ last_at: ep.lastAt, ended_at: ep.endedAt, peak: ep.peak, detail: ep.detail })
      .eq("org_id", orgId)
      .eq("id", ep.id);
    if (error) throw new Error(`tire_signal_episodes update: ${error.message}`);
  }
  const inserts = w.opened.map((ep) => ({
    org_id: orgId,
    vehicle_id: ep.vehicleId,
    positions: [...ep.positions].sort(),
    kind: ep.kind,
    started_at: ep.startedAt,
    last_at: ep.lastAt,
    ended_at: ep.endedAt,
    peak: ep.peak,
    detail: ep.detail,
  }));
  for (let i = 0; i < inserts.length; i += BATCH) {
    const { error } = await admin.from("tire_signal_episodes").insert(inserts.slice(i, i + BATCH));
    if (error) throw new Error(`tire_signal_episodes insert: ${error.message}`);
  }
  const sensorRows = w.sensors.map((x) => ({
    org_id: orgId,
    vehicle_id: x.vehicleId,
    position: x.position,
    state: x.state,
    first_seen_at: x.state.firstSeenAt,
    last_at: x.state.lastAt,
    updated_at: nowIso,
  }));
  for (let i = 0; i < sensorRows.length; i += BATCH) {
    const { error } = await admin.from("tire_sensor_states").upsert(sensorRows.slice(i, i + BATCH), { onConflict: "org_id,vehicle_id,position" });
    if (error) throw new Error(`tire_sensor_states: ${error.message}`);
  }
  const truckRows = w.trucks.map((t) => ({
    org_id: orgId,
    vehicle_id: t.vehicleId,
    encoding: t.encoding,
    encoding_source: t.encodingSource,
    encoding_proven_at: t.encodingProvenAt,
    baro_kpa: r2(t.baroKpa),
    baro_at: t.baroAt,
    swaps: t.swaps,
    usual_excess: t.usualExcess,
    updated_at: nowIso,
  }));
  for (let i = 0; i < truckRows.length; i += BATCH) {
    const { error } = await admin.from("tire_truck_states").upsert(truckRows.slice(i, i + BATCH), { onConflict: "org_id,vehicle_id" });
    if (error) throw new Error(`tire_truck_states: ${error.message}`);
  }
}
