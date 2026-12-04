/**
 * The Samsara facts the idle-text detector needs that no stored table already holds
 * (docs/plans/maintenance/IDLE-TEXTS-PLAN.md IT3, D-IT4 checks 5–8). The collector owns the vendor, so
 * the reads live here and the detector (`orchestration/idleTexts.ts`) calls them.
 *
 * ── WHY LIVE STATS, AND ONLY FOR THE TRUCKS THAT ARE IDLING ──────────────────────────────────────
 * Samsara's `/idling/events` lists an idle only once it has ENDED: measured 2026-12-01, the newest of a
 * day's 200 events ended 19 hours before, and the last 90 minutes held none while 27 trucks idled. A
 * text is about an idle that is still going on, so air temperature and PTO come from the live stats
 * endpoint instead — asked once a minute, only for the trucks with an episode past 20 minutes (a few
 * dozen at most), so the request stays one page.
 *
 * ── IDLE INCIDENTS ARE READ FROM WHAT THE DESK COLLECTED ─────────────────────────────────────────
 * The warning desk's five-minute pass already reads Samsara's alert stream; it collects the idle
 * configurations' incidents too (`isEvidenceOnlyAlert`), with their rule off so no follow-up opens.
 * This reads them back by trigger, so there is one collector of the stream, not two cursors on it.
 *
 * Every database read is org-scoped: the service role bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { IDLE_ALERT_TRIGGER, type VehicleNowFact } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { listAllPages } from "./lib/samsaraPaging.js";
import { loadSamsaraToken } from "./lib/samsaraToken.js";
import { NoSamsaraTokenError } from "./samsaraVehicleSync.js";

export interface IdleLiveStats {
  ambient: { value: number; time: string } | null;
  /** `time`: when Samsara saw the input — the PTO fact's own observation time (D-ORC112). */
  auxInputs: { name: string | null; value: boolean | null; time: string | null }[];
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);

/**
 * Samsara allows three stat types per request. Ambient air plus the first two auxiliary inputs — where a
 * PTO is wired when it is wired at all; none of 254 trucks reported any input on 2026-12-01
 * (`ptoFromAuxInputs` says what that means).
 */
const LIVE_TYPES = "ambientAirTemperatureMilliC,auxInput1,auxInput2";

/** Air temperature and auxiliary inputs for these Samsara vehicles, keyed by Samsara vehicle id. */
export async function readIdleLiveStats(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  samsaraVehicleIds: readonly string[],
  opts: { tokenOverride?: string } = {},
): Promise<Map<string, IdleLiveStats>> {
  const out = new Map<string, IdleLiveStats>();
  if (samsaraVehicleIds.length === 0) return out;
  const token = opts.tokenOverride ?? (await loadSamsaraToken(admin, env, orgId));
  if (!token) throw new NoSamsaraTokenError();
  const data = await listAllPages(env, token, "/fleet/vehicles/stats", { types: LIVE_TYPES, vehicleIds: samsaraVehicleIds.join(",") });
  for (const raw of data) {
    const v = obj(raw);
    if (!v || v.id == null) continue;
    const amb = obj(v.ambientAirTemperatureMilliC);
    const ambient = amb && typeof amb.value === "number" && typeof amb.time === "string" ? { value: amb.value, time: amb.time } : null;
    const auxInputs = ["auxInput1", "auxInput2"]
      .map((k) => obj(v[k]))
      .filter((a): a is Obj => a !== null)
      .map((a) => ({ name: typeof a.name === "string" ? a.name : null, value: typeof a.value === "boolean" ? a.value : null, time: typeof a.time === "string" ? a.time : null }));
    out.set(String(v.id), { ambient, auxInputs });
  }
  return out;
}

/**
 * One truck as Samsara says it is NOW — engine state and GPS — for the re-check seconds before an idle
 * text goes (IDLE-TEXTS D-IT5). Live, not `vehicle_positions`: the stored row is up to a poll old, and
 * the point is the minute between the decision and the send.
 */
export async function readVehicleNow(admin: SupabaseClient, env: Env, orgId: string, samsaraVehicleId: string): Promise<VehicleNowFact | null> {
  const token = await loadSamsaraToken(admin, env, orgId);
  if (!token) throw new NoSamsaraTokenError();
  const data = await listAllPages(env, token, "/fleet/vehicles/stats", { types: "engineStates,gps", vehicleIds: samsaraVehicleId });
  const v = data.map(obj).find((x) => x && String(x.id) === samsaraVehicleId);
  if (!v) return null;
  const engine = obj(v.engineState);
  const gps = obj(v.gps);
  const state = engine?.value;
  return {
    engineState: state === "On" || state === "Idle" || state === "Off" ? state : null,
    lat: typeof gps?.latitude === "number" ? gps.latitude : null,
    lng: typeof gps?.longitude === "number" ? gps.longitude : null,
    speedMph: typeof gps?.speedMilesPerHour === "number" ? gps.speedMilesPerHour : null,
    at: typeof gps?.time === "string" ? gps.time : null,
  };
}

/** Every Samsara address, raw — `yardFencesFromAddresses` picks the ones tagged `yard`. */
export async function readSamsaraAddresses(admin: SupabaseClient, env: Env, orgId: string): Promise<unknown[]> {
  const token = await loadSamsaraToken(admin, env, orgId);
  if (!token) throw new NoSamsaraTokenError();
  return listAllPages(env, token, "/addresses");
}

export interface IdleIncident {
  vehicleSamsaraId: string | null;
  driverSamsaraId: string | null;
  happenedAt: string;
  endedAt: string | null;
  url: string | null;
}

/** Samsara's idle alert incidents since a time, as the desk collected them (trigger 1019). */
export async function listIdleIncidents(admin: SupabaseClient, orgId: string, sinceIso: string): Promise<IdleIncident[]> {
  const { data, error } = await admin
    .from("samsara_warnings")
    .select("vehicle_samsara_id, driver_samsara_id, happened_at, ended_at, samsara_url")
    .eq("org_id", orgId)
    .eq("source", "alert")
    .contains("detail", { triggerIds: [IDLE_ALERT_TRIGGER] })
    .gte("happened_at", sinceIso)
    .order("happened_at", { ascending: false })
    .limit(1000);
  if (error) throw new Error(`samsara_warnings idle incidents: ${error.message}`);
  return ((data ?? []) as Record<string, string | null>[]).map((r) => ({
    vehicleSamsaraId: r.vehicle_samsara_id ?? null,
    driverSamsaraId: r.driver_samsara_id ?? null,
    happenedAt: String(r.happened_at),
    endedAt: r.ended_at ?? null,
    url: r.samsara_url ?? null,
  }));
}
