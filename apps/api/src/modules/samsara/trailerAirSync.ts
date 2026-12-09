/**
 * The trailer air job (ORC-T1 TA-2; `docs/plans/architecture/orchestrator-log/2026-12-06-ORC-T1-trailer-tire-data.md`
 * §5, §8, §9): each trailer's ATIS lamp read against its tractor power and speed, one row per trailer per day in
 * `trailer_air_days` (0731). The derivation is pure and lives in `@silvicom/shared` (`deriveTrailerAirDay`); this
 * file reads Samsara and writes the rows. Read-only against Samsara.
 *
 * ── WHAT A RUN READS ─────────────────────────────────────────────────────────────────────────────────────
 * For each day it derives, from the day's start less an hour (the state at midnight) to six hours past its end
 * (a refill that started at 23:50 finishes after midnight), capped at now:
 *   · `atisLamp` for every trailer — the trailers that answer are the lamp trailers (no list, plan §1 rule 1);
 *   · `trailerVoltage` for the lamp trailers only (Samsara's `entityIds` filter, measured exact 2026-12-06);
 *   · `gpsSpeed` only for trailers whose lamp was ON in the window — it is read only to tell on-road from parked.
 * Measured for a whole day of the fleet: 2 + 2 + 3 requests, so a run costs about seven per day it derives.
 *
 * ── WHICH DAYS ───────────────────────────────────────────────────────────────────────────────────────────
 * Today and yesterday in the org's zone (`organizations.operating_hours->>'tz'`), every run: a day's data keeps
 * arriving for hours (a gateway that was out of coverage uploads late), and a row is overwritten whole each time.
 * The org's FIRST run, with no row yet, derives the 30 days Samsara keeps, so the 14-day verdict is right from day
 * one.
 *
 * ── WRITES ───────────────────────────────────────────────────────────────────────────────────────────────
 * One row per lamp trailer per day, every column, keyed on the primary key — a full-row replace, never a partial
 * upsert (`lint:upserts`). A lamp trailer with no 360 trailer row is counted (`unmapped`), never dropped silently.
 * Service role: the `.eq("org_id", …)` on every statement is the only tenant boundary.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  chunks,
  dayRangeInstants,
  deriveTrailerAirDay,
  organizationTimezone,
  shiftDay,
  todayInZone,
  type CalendarDay,
  type LampReading,
  type SpeedReading,
  type TrailerAirDay,
  type VoltReading,
} from "@silvicom/shared";
import type { Env } from "../../env.js";
import { loadSamsaraToken } from "./lib/samsaraToken.js";
import { samsaraFetch } from "./lib/samsaraHttp.js";
import { orgsToSync, runOrgTier, startTier } from "./lib/tierRunner.js";
import { NoSamsaraTokenError } from "./samsaraVehicleSync.js";
import { forgetTrailerAirStandings } from "./trailerAirReads.js";

/** Days re-derived on every run: today and yesterday. */
export const TRAILER_AIR_REREAD_DAYS = 2;
/** The first run's reach: Samsara serves 30 days of reading history. */
export const TRAILER_AIR_BACKFILL_DAYS = 30;
const LEAD_MS = 60 * 60_000;
const TAIL_MS = 6 * 60 * 60_000;
/** Trailer ids per filtered request (~16 characters each; keeps the URL well under any limit). */
const IDS_PER_REQUEST = 100;
const MAX_PAGES = 200;
const BATCH = 500;

type ReadingRow = { entityId: string; at: number; value: unknown };

/** One reading over a window, every page, without spreading a page into `push` (a day of fleet speed is 250k rows a page). */
async function readHistory(
  env: Env,
  token: string,
  readingId: string,
  window: { from: number; to: number },
  entityIds: readonly string[] | null,
  fetchImpl?: typeof fetch,
): Promise<{ rows: ReadingRow[]; requests: number }> {
  const rows: ReadingRow[] = [];
  let requests = 0;
  const groups = entityIds === null ? [null] : chunks([...entityIds], IDS_PER_REQUEST);
  for (const ids of groups) {
    let after: string | undefined;
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw new Error(`Samsara ${readingId}: more than ${MAX_PAGES} pages — refusing a partial read`);
      const url = new URL("/readings/history", env.SAMSARA_API_URL);
      url.searchParams.set("readingId", readingId);
      url.searchParams.set("entityType", "asset");
      if (ids) url.searchParams.set("entityIds", ids.join(","));
      else url.searchParams.set("assetTypes", "trailer");
      url.searchParams.set("startTime", new Date(window.from).toISOString());
      url.searchParams.set("endTime", new Date(window.to).toISOString());
      if (after) url.searchParams.set("after", after);
      const res = await samsaraFetch(env, token, url, { priority: "backfill", fetchImpl });
      requests += 1;
      if (!res.ok) throw new Error(`Samsara ${readingId} answered ${res.status}`);
      const json = (await res.json()) as { data?: unknown[]; pagination?: { endCursor?: string; hasNextPage?: boolean } };
      for (const raw of json.data ?? []) {
        const r = raw as { entityId?: unknown; happenedAtTime?: unknown; value?: unknown };
        const at = typeof r.happenedAtTime === "string" ? Date.parse(r.happenedAtTime) : NaN;
        if (typeof r.entityId === "string" && Number.isFinite(at)) rows.push({ entityId: r.entityId, at, value: r.value });
      }
      if (!json.pagination?.hasNextPage || !json.pagination.endCursor) break;
      after = json.pagination.endCursor;
    }
  }
  return { rows, requests };
}

function byEntity<T extends { at: number }>(rows: readonly ReadingRow[], map: (r: ReadingRow) => T | null): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const v = map(r);
    if (!v) continue;
    const list = out.get(r.entityId);
    if (list) list.push(v);
    else out.set(r.entityId, [v]);
  }
  for (const list of out.values()) list.sort((a, b) => a.at - b.at);
  return out;
}

const lampOf = (r: ReadingRow): LampReading | null => (r.value === "on" || r.value === "off" ? { at: r.at, on: r.value === "on" } : null);
const voltOf = (r: ReadingRow): VoltReading | null => (typeof r.value === "number" && Number.isFinite(r.value) ? { at: r.at, volts: r.value } : null);
const speedOf = (r: ReadingRow): SpeedReading | null => (typeof r.value === "number" && Number.isFinite(r.value) ? { at: r.at, mps: r.value } : null);

export function trailerAirRow(orgId: string, trailerId: string, day: CalendarDay, d: TrailerAirDay, readEnd: number, nowIso: string) {
  return {
    org_id: orgId,
    trailer_id: trailerId,
    day,
    powered_minutes: Math.min(1440, d.poweredMinutes),
    hookups: d.hookups,
    lit_hookups: d.litHookups,
    refills_finished_min: d.refillsFinishedMin,
    refills_unhooked: d.refillsUnhooked,
    refills_open: d.refillsOpen,
    on_road_minutes: d.onRoadMinutes,
    on_road_episodes: d.onRoadEpisodes,
    parked_minutes: d.parkedMinutes,
    blips: d.blips,
    lamp_on_unpowered: d.lampOnUnpowered,
    lamp_readings: d.lampReadings,
    volt_readings: d.voltReadings,
    speed_readings: d.speedReadings,
    read_end: new Date(readEnd).toISOString(),
    derived_at: nowIso,
  };
}

export interface TrailerAirSyncResult {
  days: number;
  backfill: boolean;
  lampTrailers: number;
  unmapped: number;
  rows: number;
  finishedRefills: number;
  unhookedRefills: number;
  requests: number;
}

export interface TrailerAirSyncOptions {
  now?: Date;
  fetchImpl?: typeof fetch;
  tokenOverride?: string;
}

/** One run for one org (header). */
export async function syncTrailerAir(admin: SupabaseClient, env: Env, orgId: string, opts: TrailerAirSyncOptions = {}): Promise<TrailerAirSyncResult> {
  const token = opts.tokenOverride ?? (await loadSamsaraToken(admin, env, orgId));
  if (!token) throw new NoSamsaraTokenError();
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const nowIso = now.toISOString();

  const [orgRes, trailersRes, anyRowRes] = await Promise.all([
    admin.from("organizations").select("operating_hours").eq("id", orgId).maybeSingle(),
    admin.from("trailers").select("id, samsara_asset_id").eq("org_id", orgId).not("samsara_asset_id", "is", null),
    admin.from("trailer_air_days").select("day").eq("org_id", orgId).limit(1),
  ]);
  if (orgRes.error) throw new Error(`organizations: ${orgRes.error.message}`);
  if (trailersRes.error) throw new Error(`trailers: ${trailersRes.error.message}`);
  if (anyRowRes.error) throw new Error(`trailer_air_days: ${anyRowRes.error.message}`);
  const zone = organizationTimezone(orgRes.data?.operating_hours as object | null | undefined);
  const trailerOf = new Map((trailersRes.data ?? []).map((t) => [String(t.samsara_asset_id), String(t.id)]));
  const backfill = (anyRowRes.data ?? []).length === 0;

  const today = todayInZone(now, zone);
  const span = backfill ? TRAILER_AIR_BACKFILL_DAYS : TRAILER_AIR_REREAD_DAYS;
  const days = Array.from({ length: span }, (_, i) => shiftDay(today, i - (span - 1)));

  const result: TrailerAirSyncResult = { days: days.length, backfill, lampTrailers: 0, unmapped: 0, rows: 0, finishedRefills: 0, unhookedRefills: 0, requests: 0 };
  const lampSeen = new Set<string>();
  const unmappedSeen = new Set<string>();
  for (const day of days) {
    const { start, endExclusive } = dayRangeInstants(day, day, zone);
    const dayStart = Date.parse(start);
    const dayEnd = Date.parse(endExclusive);
    if (dayStart >= nowMs) continue;
    const window = { from: dayStart - LEAD_MS, to: Math.min(dayEnd + TAIL_MS, nowMs) };

    const lampRead = await readHistory(env, token, "atisLamp", window, null, opts.fetchImpl);
    const lamp = byEntity(lampRead.rows, lampOf);
    const mapped = [...lamp.keys()].filter((sid) => {
      if (trailerOf.has(sid)) return true;
      unmappedSeen.add(sid);
      return false;
    });
    const lit = mapped.filter((sid) => lamp.get(sid)!.some((r) => r.on));
    const voltRead = mapped.length ? await readHistory(env, token, "trailerVoltage", window, mapped, opts.fetchImpl) : { rows: [], requests: 0 };
    const speedRead = lit.length ? await readHistory(env, token, "gpsSpeed", window, lit, opts.fetchImpl) : { rows: [], requests: 0 };
    result.requests += lampRead.requests + voltRead.requests + speedRead.requests;
    const volts = byEntity(voltRead.rows, voltOf);
    const speeds = byEntity(speedRead.rows, speedOf);

    const rows = mapped.map((sid) => {
      lampSeen.add(sid);
      const d = deriveTrailerAirDay({ dayStart, dayEnd, readEnd: window.to, lamp: lamp.get(sid)!, volts: volts.get(sid) ?? [], speeds: speeds.get(sid) ?? [] });
      result.finishedRefills += d.refillsFinishedMin.length;
      result.unhookedRefills += d.refillsUnhooked;
      return trailerAirRow(orgId, trailerOf.get(sid)!, day, d, window.to, nowIso);
    });
    for (let i = 0; i < rows.length; i += BATCH) {
      const { error } = await admin.from("trailer_air_days").upsert(rows.slice(i, i + BATCH), { onConflict: "org_id,trailer_id,day" });
      if (error) throw new Error(`trailer_air_days write: ${error.message}`);
    }
    result.rows += rows.length;
  }
  result.lampTrailers = lampSeen.size;
  result.unmapped = unmappedSeen.size;
  // New rows: the standings this process keeps for the org are now older than the table (trailerAirReads.ts).
  forgetTrailerAirStandings(orgId);
  return result;
}

/**
 * Started by `startSamsaraScheduler` (one process fleet-wide, docs/WORKER-DEPLOYMENT.md), through the jobs ledger
 * like the odometer and IFTA tiers: four runs a day is four ledger rows, and a failed one shows in Settings › Data &
 * sync. First run at fifteen minutes, after the deploy window (the odometer tier's reasoning).
 */
export function startTrailerAirTier(env: Env): void {
  startTier(env, "trailer-air", 900_000, env.SAMSARA_TRAILER_AIR_SYNC_HOURS * 3_600_000, async (admin) => {
    for (const orgId of await orgsToSync(admin, env)) {
      await runOrgTier(admin, env, orgId, "sync_trailer_air", async () => ({ ...(await syncTrailerAir(admin, env, orgId)) }));
    }
  });
}
