/**
 * Follow-ups › Idling — the idle-text episodes for the tab (docs/plans/maintenance/IDLE-TEXTS-PLAN.md IT4,
 * D-IT11): every stop at which a parked truck idled 15+ minutes in the range, newest first, with the
 * truck's unit, the driver the detector named, and the texts decided for it.
 *
 * ── A DAY IS THE CARRIER'S ───────────────────────────────────────────────────────────────────────
 * "Today" is the carrier's calendar day as a half-open instant range (`dayRangeInstants`), read from the
 * org's operating hours as the module's other readers do — never a UTC midnight, which would move the
 * evening's stops into tomorrow for a Central carrier (docs/plans: "a calendar day is not an instant").
 *
 * Every read filters on `org_id`: the service role bypasses RLS, so these filters are the tenant boundary.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  dayRangeInstants,
  organizationTimezone,
  shiftDay,
  todayInZone,
  type IdleEpisodeLine,
  type IdleEpisodeList,
  type IdleEpisodeRange,
} from "@silvicom/shared";
import { readIdleTextMode } from "./idleTextsStore.js";

/** ~300 stops a day were measured (plan §1); a week is ~2,100. The cap is said, never silent. */
export const IDLE_EPISODE_CAP = 3000;
const PAGE = 1000;
const ID_CHUNK = 200;

type EpisodeRow = {
  id: string;
  vehicle_id: string;
  driver_id: string | null;
  idle_since: string;
  started_lat: number;
  started_lng: number;
  state: string | null;
  ended_at: string | null;
  end_reason: IdleEpisodeLine["endReason"];
  idle_minutes: number;
  decision: IdleEpisodeLine["decision"];
  hold_reason: string | null;
  samsara_incident_url: string | null;
};

const chunks = <T>(xs: readonly T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

async function rangeStart(admin: SupabaseClient, orgId: string, range: IdleEpisodeRange, now: Date): Promise<string> {
  const { data, error } = await admin.from("organizations").select("operating_hours").eq("id", orgId).maybeSingle();
  if (error) throw new Error(`organizations: ${error.message}`);
  const zone = organizationTimezone((data as { operating_hours?: object | null } | null)?.operating_hours);
  const today = todayInZone(now, zone);
  const from = range === "week" ? shiftDay(today, -6) : today;
  return dayRangeInstants(from, today, zone).start;
}

async function readEpisodes(admin: SupabaseClient, orgId: string, sinceIso: string): Promise<{ rows: EpisodeRow[]; truncated: boolean }> {
  const rows: EpisodeRow[] = [];
  for (let from = 0; from < IDLE_EPISODE_CAP; from += PAGE) {
    const { data, error } = await admin
      .from("idle_episodes")
      .select("id, vehicle_id, driver_id, idle_since, started_lat, started_lng, state, ended_at, end_reason, idle_minutes, decision, hold_reason, samsara_incident_url")
      .eq("org_id", orgId)
      .gte("idle_since", sinceIso)
      .order("idle_since", { ascending: false })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`idle_episodes: ${error.message}`);
    const page = (data ?? []) as EpisodeRow[];
    rows.push(...page);
    if (page.length < PAGE) return { rows, truncated: false };
  }
  return { rows, truncated: true };
}

export async function readIdleEpisodeList(admin: SupabaseClient, orgId: string, range: IdleEpisodeRange, now: Date = new Date()): Promise<IdleEpisodeList> {
  const [sinceIso, mode] = await Promise.all([rangeStart(admin, orgId, range, now), readIdleTextMode(admin, orgId)]);
  const { rows, truncated } = await readEpisodes(admin, orgId, sinceIso);

  const units = new Map<string, string>();
  for (const ids of chunks([...new Set(rows.map((r) => r.vehicle_id))], ID_CHUNK)) {
    const { data, error } = await admin.from("vehicles").select("id, unit_number").eq("org_id", orgId).in("id", ids);
    if (error) throw new Error(`vehicles: ${error.message}`);
    for (const v of (data ?? []) as { id: string; unit_number: string }[]) units.set(v.id, v.unit_number);
  }
  const drivers = new Map<string, { name: string | null; phone: string | null }>();
  for (const ids of chunks([...new Set(rows.map((r) => r.driver_id).filter((id): id is string => !!id))], ID_CHUNK)) {
    const { data, error } = await admin.from("drivers").select("id, full_name, phone").eq("org_id", orgId).in("id", ids);
    if (error) throw new Error(`drivers: ${error.message}`);
    for (const d of (data ?? []) as { id: string; full_name: string | null; phone: string | null }[]) drivers.set(d.id, { name: d.full_name, phone: d.phone });
  }
  const texts = new Map<string, IdleEpisodeLine["texts"]>();
  for (const ids of chunks(rows.map((r) => r.id), ID_CHUNK)) {
    const { data, error } = await admin.from("idle_texts").select("episode_id, kind, mode, decided_at, body").eq("org_id", orgId).in("episode_id", ids).order("decided_at", { ascending: true });
    if (error) throw new Error(`idle_texts: ${error.message}`);
    for (const t of (data ?? []) as { episode_id: string; kind: "first" | "second" | "evening"; mode: "watch" | "sent" | "failed"; decided_at: string; body: string }[]) {
      texts.set(t.episode_id, [...(texts.get(t.episode_id) ?? []), { kind: t.kind, mode: t.mode, at: t.decided_at, body: t.body }]);
    }
  }

  return {
    mode,
    truncated,
    episodes: rows.map((r) => ({
      id: r.id,
      unit: units.get(r.vehicle_id) ?? null,
      driverName: r.driver_id ? (drivers.get(r.driver_id)?.name ?? null) : null,
      driverPhone: r.driver_id ? (drivers.get(r.driver_id)?.phone ?? null) : null,
      state: r.state,
      lat: r.started_lat,
      lng: r.started_lng,
      idleSince: r.idle_since,
      endedAt: r.ended_at,
      endReason: r.end_reason,
      idleMinutes: r.idle_minutes,
      decision: r.decision,
      holdReason: r.hold_reason,
      samsaraIncidentUrl: r.samsara_incident_url,
      texts: texts.get(r.id) ?? [],
    })),
  };
}
