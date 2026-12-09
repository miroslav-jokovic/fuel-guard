/**
 * Where each trailer's air stands (ORC-T1 TA-3, the shop hand-off D-RW42): the read the road worker's tire detector
 * (RW-R1t) uses, so nothing outside this collector queries `trailer_air_days` (0731, table-modules).
 *
 * The day judged is YESTERDAY in the org's zone, the newest day the job has seen whole. Today's row is re-derived
 * every run until the day ends (`trailerAirSync.ts`, TRAILER_AIR_REREAD_DAYS), so judging it would let a verdict
 * appear and vanish within a day. Two reads:
 *   1. every row of the 14-day window, for every trailer (one row per trailer per day the lamp reported);
 *   2. for the trailers that are bad on that day only, ALL their rows up to it, because a bad run's first day can lie
 *      anywhere back (`trailerAirStanding`). 0731 keeps every row, so that day never moves.
 * Both are paged past PostgREST's 1,000-row cap (`fetchAllPaged`), and both are org-scoped: the API reads with the
 * service role, which bypasses RLS.
 *
 * Kept for TRAILER_AIR_STANDINGS_TTL_MS per org and judged day (audit T1#9): the road worker's detector asks every five
 * minutes, but the rows change only when `sync_trailer_air` runs (four times a day) and 0731 keeps every row, so a bad
 * trailer's whole history was re-read 288 times a day for a fact that moves a few times. The sync forgets the org's
 * entry when it writes (`forgetTrailerAirStandings`), so in its own process a new verdict shows at once; in another
 * process within the hour. A failed read is never kept (`createTtlCache`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { createTtlCache } from "../../lib/ttlCache.js";
import {
  fetchAllPaged,
  fetchAllPagedIn,
  lastDaysStart,
  organizationTimezone,
  shiftDay,
  todayInZone,
  trailerAirStanding,
  TRAILER_AIR_WINDOW_DAYS,
  type CalendarDay,
  type TrailerAirDayRow,
  type TrailerAirStanding,
} from "@silvicom/shared";

const COLUMNS =
  "trailer_id, day, powered_minutes, hookups, lit_hookups, refills_finished_min, refills_unhooked, refills_open, on_road_minutes, on_road_episodes, parked_minutes, blips, lamp_on_unpowered, lamp_readings, volt_readings, speed_readings";

const num = (v: unknown): number => (typeof v === "number" ? v : Number(v));

function rowOf(r: Record<string, unknown>): { trailerId: string } & TrailerAirDayRow {
  return {
    trailerId: String(r.trailer_id),
    day: String(r.day),
    facts: {
      poweredMinutes: num(r.powered_minutes),
      hookups: num(r.hookups),
      litHookups: num(r.lit_hookups),
      refillsFinishedMin: ((r.refills_finished_min as unknown[] | null) ?? []).map(num),
      refillsUnhooked: num(r.refills_unhooked),
      refillsOpen: num(r.refills_open),
      onRoadMinutes: num(r.on_road_minutes),
      onRoadEpisodes: num(r.on_road_episodes),
      parkedMinutes: num(r.parked_minutes),
      blips: num(r.blips),
      lampOnUnpowered: num(r.lamp_on_unpowered),
      lampReadings: num(r.lamp_readings),
      voltReadings: num(r.volt_readings),
      speedReadings: num(r.speed_readings),
    },
  };
}

function byTrailer(rows: ReadonlyArray<{ trailerId: string } & TrailerAirDayRow>): Map<string, TrailerAirDayRow[]> {
  const out = new Map<string, TrailerAirDayRow[]>();
  for (const { trailerId, day, facts } of rows) {
    const list = out.get(trailerId) ?? [];
    list.push({ day, facts });
    out.set(trailerId, list);
  }
  return out;
}

export interface TrailerAirStandingsRead {
  asOfDay: CalendarDay;
  /** Every trailer with a row in the 14-day window ending on `asOfDay`, good or bad. */
  standings: TrailerAirStanding[];
}

export const TRAILER_AIR_STANDINGS_TTL_MS = 3_600_000;
const standingsCache = createTtlCache<TrailerAirStandingsRead>(TRAILER_AIR_STANDINGS_TTL_MS);

/** Called by the sync after it writes an org's rows, so the next read in this process judges them. */
export function forgetTrailerAirStandings(orgId: string): void {
  standingsCache.forget((key) => key.startsWith(`${orgId}:`));
}

export async function readTrailerAirStandings(admin: SupabaseClient, orgId: string, now: Date): Promise<TrailerAirStandingsRead> {
  const org = await admin.from("organizations").select("operating_hours").eq("id", orgId).maybeSingle();
  if (org.error) throw new Error(`organizations: ${org.error.message}`);
  const asOfDay = shiftDay(todayInZone(now, organizationTimezone(org.data?.operating_hours as object | null | undefined)), -1);
  return standingsCache.get(`${orgId}:${asOfDay}`, () => standingsOn(admin, orgId, asOfDay));
}

async function standingsOn(admin: SupabaseClient, orgId: string, asOfDay: CalendarDay): Promise<TrailerAirStandingsRead> {
  const from = lastDaysStart(asOfDay, TRAILER_AIR_WINDOW_DAYS);

  const window = await fetchAllPaged<Record<string, unknown>>((a, b) =>
    admin.from("trailer_air_days").select(COLUMNS).eq("org_id", orgId).gte("day", from).lte("day", asOfDay).order("trailer_id").order("day").range(a, b),
  );
  const first = byTrailer(window.map(rowOf));
  const standings = new Map([...first].map(([id, rows]) => [id, trailerAirStanding(id, rows, asOfDay)]));

  const bad = [...standings.values()].filter((s) => s.verdict.leak || s.verdict.refillNeverFinishes).map((s) => s.trailerId);
  if (bad.length > 0) {
    const history = await fetchAllPagedIn(bad, (ids) => (a, b) =>
      admin.from("trailer_air_days").select(COLUMNS).eq("org_id", orgId).in("trailer_id", [...ids]).lte("day", asOfDay).order("trailer_id").order("day").range(a, b),
    );
    for (const [id, rows] of byTrailer((history as Record<string, unknown>[]).map(rowOf))) standings.set(id, trailerAirStanding(id, rows, asOfDay));
  }
  return { asOfDay, standings: [...standings.values()] };
}
