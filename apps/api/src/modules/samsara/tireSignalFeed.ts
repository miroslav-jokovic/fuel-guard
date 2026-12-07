/**
 * The tire data contract's poll (ORC-T1 v2, T1-6; orchestrator-log 2026-12-06-ORC-T1-v2-plan.md). Runs in the same
 * five-minute TPMS tier as the 0720 fold, AFTER it and on the same pressure readings, so for as long as both exist
 * the two records can be compared poll for poll (Shadow on Shadow) — and a failure here never costs the old one.
 *
 * ── WHAT IT READS ────────────────────────────────────────────────────────────────────────────────────────
 * Besides the pressure the old fold already fetched: every tire's TEMPERATURE (`axle{n}tirefromleft{m}temperature`,
 * °C, sent at the same instant as its pressure — F1) and the truck's BAROMETER (`barometerPressure`, kPa — F3).
 * 24 + 1 more reading ids, five a request: six more `/readings/latest` requests a poll on the `level_two` governor.
 * A temperature is paired with its pressure only at the identical timestamp; an unpaired pressure folds with no
 * temperature (judged uncorrected, never taught to the slope), which is what F1's 1:1 pairing makes rare.
 *
 * ── WHAT IT DECIDES ──────────────────────────────────────────────────────────────────────────────────────
 * Nothing about messages. Each truck is folded by `foldTruckPoll` (@silvicom/shared, pure); the encoding in force is
 * the stored one after `inheritEncodings` over every truck this org has tire facts for, with each truck's make,
 * model and year from the roster (plan §1 rule 3). The writes are `tireStateStore.ts`'s.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  chunks,
  foldTruckPoll,
  inheritEncodings,
  ownSlope,
  TIRE_BAROMETER_READING_ID,
  TIRE_POSITIONS,
  tireTemperatureReadingId,
  tirePositionOfTemperature,
  type TirePollReading,
  type TireSignalEpisode,
  type TireTruckState,
  type TruckEncoding,
} from "@silvicom/shared";
import type { Env } from "../../env.js";
import { fetchLatestReadings, type TireReadingRow } from "./tirePressureFeed.js";
import { loadTireStates, saveTireStates, tireStateKey, type TireStateWrites } from "./tireStateStore.js";

export interface TireSignalSyncResult {
  trucks: number;
  positionsMoved: number;
  opened: number;
  ended: number;
  /** Stored fold states that failed the contract's schema and restarted (should stay 0). */
  invalidStates: number;
  /** Pressures with no temperature at the same instant. */
  unpaired: number;
}

type VehicleFacts = { id: string; make: string | null; model: string | null; year: number | null };

async function vehicleFacts(admin: SupabaseClient, orgId: string, samsaraIds: readonly string[]): Promise<Map<string, VehicleFacts>> {
  const out = new Map<string, VehicleFacts>();
  for (const part of chunks([...new Set(samsaraIds)])) {
    const { data, error } = await admin.from("vehicles").select("id, samsara_vehicle_id, make, model, year").eq("org_id", orgId).in("samsara_vehicle_id", part).limit(1000);
    if (error) throw new Error(`vehicles: ${error.message}`);
    for (const v of (data ?? []) as Array<{ id: string; samsara_vehicle_id: string | null; make: string | null; model: string | null; year: number | null }>) {
      if (v.samsara_vehicle_id) out.set(v.samsara_vehicle_id, { id: v.id, make: v.make, model: v.model, year: v.year });
    }
  }
  return out;
}

/** The encoding each truck is judged in this poll: its own evidence, else what every proven truck of its model agrees. */
function encodingsInForce(trucks: ReadonlyMap<string, TireTruckState>, facts: readonly VehicleFacts[], nowIso: string): Map<string, TireTruckState> {
  const byId = new Map(facts.map((f) => [f.id, f]));
  const ids = new Set([...trucks.keys(), ...byId.keys()]);
  const list: TruckEncoding[] = [...ids].map((id) => {
    const t = trucks.get(id);
    const f = byId.get(id);
    return { vehicleId: id, make: f?.make ?? null, model: f?.model ?? null, year: f?.year ?? null, encoding: t?.encoding ?? "unknown", source: t?.encodingSource ?? "none" };
  });
  const out = new Map<string, TireTruckState>();
  for (const e of inheritEncodings(list)) {
    const t = trucks.get(e.vehicleId);
    const kept = t && t.encodingSource === e.source && t.encoding === e.encoding;
    out.set(e.vehicleId, {
      vehicleId: e.vehicleId,
      encoding: e.encoding,
      encodingSource: e.source,
      encodingProvenAt: e.source === "none" ? null : kept ? (t.encodingProvenAt ?? nowIso) : nowIso,
      baroKpa: t?.baroKpa ?? null,
      baroAt: t?.baroAt ?? null,
      swaps: t?.swaps ?? {},
      usualExcess: t?.usualExcess ?? {},
    });
  }
  return out;
}

/**
 * One poll for one org, on the pressure readings the 0720 fold already fetched. `readings` are those rows; this
 * fetches the temperatures and barometers itself.
 */
export async function syncTireSignals(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  token: string,
  pressures: readonly TireReadingRow[],
  opts: { fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<TireSignalSyncResult> {
  const nowIso = (opts.now ?? new Date()).toISOString();
  const extra = await fetchLatestReadings(env, token, [...TIRE_POSITIONS.map(tireTemperatureReadingId), TIRE_BAROMETER_READING_ID], opts.fetchImpl);
  const temps = new Map<string, number>();
  const baro = new Map<string, { kpa: number; at: string }>();
  for (const r of extra) {
    if (r.readingId === TIRE_BAROMETER_READING_ID) baro.set(r.entityId, { kpa: r.value, at: r.at });
    else {
      const p = tirePositionOfTemperature(r.readingId);
      if (p) temps.set(`${r.entityId}|${p}|${r.at}`, r.value);
    }
  }

  const facts = await vehicleFacts(admin, orgId, pressures.map((r) => r.entityId));
  const state = await loadTireStates(admin, orgId);
  const encodings = encodingsInForce(state.trucks, [...facts.values()], nowIso);
  const fleetSlopes = [...state.sensors.values()].map((s) => ownSlope(s.slope));

  const result: TireSignalSyncResult = { trucks: 0, positionsMoved: 0, opened: 0, ended: 0, invalidStates: state.invalid, unpaired: 0 };
  const byTruck = new Map<string, { samsaraId: string; readings: TirePollReading[] }>();
  for (const r of pressures) {
    const v = facts.get(r.entityId);
    if (!v) continue; // the 0720 fold counts unmapped readings
    const tempC = temps.get(`${r.entityId}|${r.position}|${r.at}`) ?? null;
    if (tempC === null) result.unpaired += 1;
    const t = byTruck.get(v.id) ?? { samsaraId: r.entityId, readings: [] };
    t.readings.push({ position: r.position, kpa: r.kpa, tempC, at: r.at });
    byTruck.set(v.id, t);
  }

  const writes: TireStateWrites = { sensors: [], trucks: [], opened: [], changed: [] };
  const openOf = (vehicleId: string): TireSignalEpisode[] => [...state.open.values()].filter((e) => e.vehicleId === vehicleId);
  for (const [vehicleId, { samsaraId, readings }] of byTruck) {
    const truck = encodings.get(vehicleId)!;
    const sensors = new Map(TIRE_POSITIONS.flatMap((p) => {
      const s = state.sensors.get(tireStateKey(vehicleId, p));
      return s ? [[p, s] as const] : [];
    }));
    const out = foldTruckPoll({ vehicleId, truck, encoding: truck.encoding, sensors, open: openOf(vehicleId), readings, baro: baro.get(samsaraId) ?? null, fleetSlopes });
    if (out.sensors.size === 0) continue; // a parked truck repeats its last readings: nothing moved, nothing to write
    result.trucks += 1;
    result.positionsMoved += out.sensors.size;
    result.opened += out.opened.length;
    result.ended += out.changed.filter((e) => e.endedAt).length;
    for (const [position, s] of out.sensors) writes.sensors.push({ vehicleId, position, state: s });
    writes.trucks.push(out.truck);
    writes.opened.push(...out.opened);
    writes.changed.push(...out.changed);
  }
  await saveTireStates(admin, orgId, writes, nowIso);
  return result;
}
