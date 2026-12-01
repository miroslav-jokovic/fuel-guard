/**
 * Follow-ups › Idling — the idle-text episodes for the tab (docs/plans/maintenance/IDLE-TEXTS-PLAN.md IT4,
 * D-IT11): every stop at which a parked truck idled 15+ minutes on the picked days, newest first, with the
 * truck's unit, the driver the detector named, and the texts decided for it.
 *
 * ── A DAY IS THE CARRIER'S ───────────────────────────────────────────────────────────────────────
 * Each picked day — today when none is — is the carrier's calendar day as a half-open instant range (`dayRangeInstants`), read from the
 * org's operating hours as the module's other readers do — never a UTC midnight, which would move the
 * evening's stops into tomorrow for a Central carrier (docs/plans: "a calendar day is not an instant").
 *
 * Every read filters on `org_id`: the service role bypasses RLS, so these filters are the tenant boundary.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  dayRangeInstants,
  fetchAllPaged,
  IDLE_EPISODE_MAX_DAYS,
  mapChunks,
  organizationTimezone,
  shiftDay,
  todayInZone,
  type IdleEpisodeLine,
  type IdleEpisodeList,
  type IdleEpisodeQuery,
} from "@silvicom/shared";
import { readIdleTextMode } from "./idleTextsStore.js";

/** ~300 stops a day were measured (plan §1): a month is ~9,300. The cap is said, never silent. */
export const IDLE_EPISODE_CAP = 10_000;
const PAGE = 1000;

/** The From/To asked for is longer than a month. */
export class IdleRangeTooLongError extends Error {}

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
type TextRow = { episode_id: string; kind: "first" | "second" | "evening"; mode: "watch" | "sent" | "failed"; decided_at: string; body: string };

/** The picked days as instants of the carrier's zone; no days picked is today. */
async function dayWindow(admin: SupabaseClient, orgId: string, q: IdleEpisodeQuery, now: Date): Promise<{ start: string; endExclusive: string }> {
  const { data, error } = await admin.from("organizations").select("operating_hours").eq("id", orgId).maybeSingle();
  if (error) throw new Error(`organizations: ${error.message}`);
  const zone = organizationTimezone((data as { operating_hours?: object | null } | null)?.operating_hours);
  const to = q.to ?? todayInZone(now, zone);
  const from = q.from ?? to;
  if (from < shiftDay(to, -(IDLE_EPISODE_MAX_DAYS - 1))) throw new IdleRangeTooLongError(`At most ${IDLE_EPISODE_MAX_DAYS} days at a time.`);
  return dayRangeInstants(from, to, zone);
}

async function readEpisodes(admin: SupabaseClient, orgId: string, w: { start: string; endExclusive: string }): Promise<{ rows: EpisodeRow[]; truncated: boolean }> {
  const rows: EpisodeRow[] = [];
  for (let from = 0; from < IDLE_EPISODE_CAP; from += PAGE) {
    const { data, error } = await admin
      .from("idle_episodes")
      .select("id, vehicle_id, driver_id, idle_since, started_lat, started_lng, state, ended_at, end_reason, idle_minutes, decision, hold_reason, samsara_incident_url")
      .eq("org_id", orgId)
      .gte("idle_since", w.start)
      .lt("idle_since", w.endExclusive)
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

/** `ids` read in the house's `.in()` chunks (`mapChunks`, IN_LIST_CHUNK: the URL and the 1,000-row ceilings). */
async function readByIds<T>(ids: readonly string[], read: (chunk: string[]) => PromiseLike<{ data: unknown; error: { message: string } | null }>, label: string): Promise<T[]> {
  const parts = await mapChunks([...new Set(ids)], async (chunk) => {
    const { data, error } = await read(chunk);
    if (error) throw new Error(`${label}: ${error.message}`);
    return (data ?? []) as T[];
  });
  return parts.flat();
}

export async function readIdleEpisodeList(admin: SupabaseClient, orgId: string, q: IdleEpisodeQuery = {}, now: Date = new Date()): Promise<IdleEpisodeList> {
  const [w, mode] = await Promise.all([dayWindow(admin, orgId, q, now), readIdleTextMode(admin, orgId)]);
  const { rows, truncated } = await readEpisodes(admin, orgId, w);

  const [vehicles, drivers, texts] = await Promise.all([
    readByIds<{ id: string; unit_number: string }>(rows.map((r) => r.vehicle_id), (ids) => admin.from("vehicles").select("id, unit_number").eq("org_id", orgId).in("id", ids), "vehicles"),
    readByIds<{ id: string; full_name: string | null; phone: string | null }>(
      rows.map((r) => r.driver_id).filter((id): id is string => !!id),
      (ids) => admin.from("drivers").select("id, full_name, phone").eq("org_id", orgId).in("id", ids),
      "drivers",
    ),
    // A stop's texts are decided after it began, so every text of the listed stops is at or after the window's
    // start — read by date, not by a list of thousands of episode ids, and matched to the stops below.
    rows.length === 0
      ? Promise.resolve([] as TextRow[])
      : fetchAllPaged<TextRow>((from, to) =>
          admin
            .from("idle_texts")
            .select("episode_id, kind, mode, decided_at, body")
            .eq("org_id", orgId)
            .gte("decided_at", w.start)
            .order("decided_at", { ascending: true })
            .order("episode_id", { ascending: true })
            .range(from, to),
        ),
  ]);
  const units = new Map(vehicles.map((v) => [v.id, v.unit_number]));
  const people = new Map(drivers.map((d) => [d.id, d]));
  const byEpisode = new Map<string, IdleEpisodeLine["texts"]>();
  for (const t of texts) byEpisode.set(t.episode_id, [...(byEpisode.get(t.episode_id) ?? []), { kind: t.kind, mode: t.mode, at: t.decided_at, body: t.body }]);

  return {
    mode,
    truncated,
    episodes: rows.map((r) => ({
      id: r.id,
      unit: units.get(r.vehicle_id) ?? null,
      driverName: r.driver_id ? (people.get(r.driver_id)?.full_name ?? null) : null,
      driverPhone: r.driver_id ? (people.get(r.driver_id)?.phone ?? null) : null,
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
      texts: byEpisode.get(r.id) ?? [],
    })),
  };
}
