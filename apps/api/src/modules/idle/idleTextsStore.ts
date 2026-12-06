/**
 * Idle texts — the idle module's reads and writes of its three tables (0677) and of the truck and driver
 * facts the detector needs (docs/plans/maintenance/IDLE-TEXTS-PLAN.md IT3, D-IT3/D-IT7).
 *
 * The detector's tick (`orchestration/idleTexts.ts`) composes these with the Samsara, loads and messaging
 * reads; it names no table itself. I/O only — what any of it means is `@silvicom/shared`'s
 * (`idleTextDecision`, `episodeStep`, `episodeDecision`).
 *
 * ── NO UPSERT ────────────────────────────────────────────────────────────────────────────────────
 * An episode is INSERTED once (the unique (org, vehicle, idle_since) key turns a second insert from an
 * overlapping tick into 23505, which is "already open", not a failure) and UPDATED by id after that —
 * never a partial upsert (`lint:upserts`). `idle_texts` is append-only evidence: one insert per
 * (episode, kind), and its unique key makes a repeated decision a no-op the same way.
 *
 * Every statement filters on `org_id`: the service role bypasses RLS, so these filters are the tenant
 * boundary.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { IdleEpisodeDecision, IdleEpisodeEndReason, IdleTextKind } from "@silvicom/shared";

export type IdleTextMode = "off" | "watch" | "on";

const isUniqueViolation = (e: unknown) => (e as { code?: string } | null)?.code === "23505";

/** The switch (D-IT7). No row is Watch: detection runs from the first deploy, nothing is sent. */
export async function readIdleTextMode(admin: SupabaseClient, orgId: string): Promise<IdleTextMode> {
  const { data, error } = await admin.from("idle_text_settings").select("mode").eq("org_id", orgId).maybeSingle();
  if (error) throw new Error(`idle_text_settings: ${error.message}`);
  const mode = (data as { mode?: string } | null)?.mode;
  return mode === "off" || mode === "on" ? mode : "watch";
}

/** The switch for Settings › Notifications: the mode, and who set it when (D-IT7). No row is Watch, never set. */
export async function readIdleTextSetting(admin: SupabaseClient, orgId: string): Promise<{ mode: IdleTextMode; updatedAt: string | null; updatedByName: string | null }> {
  const { data, error } = await admin.from("idle_text_settings").select("mode, updated_by, updated_at").eq("org_id", orgId).maybeSingle();
  if (error) throw new Error(`idle_text_settings: ${error.message}`);
  const row = data as { mode: string; updated_by: string | null; updated_at: string } | null;
  let updatedByName: string | null = null;
  if (row?.updated_by) {
    // `user_profiles` is keyed by the person; the id comes from this org's own row.
    const { data: p } = await admin.from("user_profiles").select("full_name").eq("user_id", row.updated_by).maybeSingle();
    updatedByName = (p as { full_name: string | null } | null)?.full_name ?? null;
  }
  const mode = row?.mode === "off" || row?.mode === "on" ? row.mode : "watch";
  return { mode, updatedAt: row ? row.updated_at : null, updatedByName };
}

/** The switch, as a whole row on its primary key (every column written: never a partial upsert). */
export async function saveIdleTextMode(admin: SupabaseClient, orgId: string, mode: IdleTextMode, actorId: string, now: Date): Promise<void> {
  const { error } = await admin
    .from("idle_text_settings")
    .upsert({ org_id: orgId, mode, updated_by: actorId, updated_at: now.toISOString() }, { onConflict: "org_id" });
  if (error) throw new Error(`idle_text_settings: ${error.message}`);
}

export interface OpenEpisodeRow {
  id: string;
  vehicle_id: string;
  idle_since: string;
  started_lat: number;
  started_lng: number;
  samsara_incident_url: string | null;
  /** The last minute that saw the truck idling on a live sample (`episodeStep`'s blip bound, Q-IT10). */
  last_checked_at: string;
}

export async function readOpenEpisodes(admin: SupabaseClient, orgId: string): Promise<OpenEpisodeRow[]> {
  const { data, error } = await admin
    .from("idle_episodes")
    .select("id, vehicle_id, idle_since, started_lat, started_lng, samsara_incident_url, last_checked_at")
    .eq("org_id", orgId)
    .is("ended_at", null)
    .limit(1000);
  if (error) throw new Error(`idle_episodes open: ${error.message}`);
  return (data ?? []) as OpenEpisodeRow[];
}

export interface NewEpisode {
  vehicleId: string;
  idleSince: string;
  lat: number;
  lng: number;
  state: string | null;
  now: string;
}

/** Open an episode. Null when another tick opened the same one first. */
export async function openEpisode(admin: SupabaseClient, orgId: string, e: NewEpisode): Promise<OpenEpisodeRow | null> {
  const { data, error } = await admin
    .from("idle_episodes")
    .insert({
      org_id: orgId,
      vehicle_id: e.vehicleId,
      idle_since: e.idleSince,
      started_lat: e.lat,
      started_lng: e.lng,
      state: e.state,
      last_checked_at: e.now,
      idle_minutes: Math.max(0, Math.floor((Date.parse(e.now) - Date.parse(e.idleSince)) / 60_000)),
    })
    .select("id, vehicle_id, idle_since, started_lat, started_lng, samsara_incident_url, last_checked_at")
    .single();
  if (isUniqueViolation(error)) return null;
  if (error || !data) throw new Error(`idle_episodes open: ${error?.message ?? "no row"}`);
  return data as OpenEpisodeRow;
}

/**
 * The ended episode of this truck's idle instant, if one exists — the row an `openEpisode` unique
 * violation collided with. The caller decides whether the stop resumes (`resumesEndedEpisode`).
 */
export async function readEndedEpisode(admin: SupabaseClient, orgId: string, vehicleId: string, idleSince: string): Promise<OpenEpisodeRow | null> {
  const { data, error } = await admin
    .from("idle_episodes")
    .select("id, vehicle_id, idle_since, started_lat, started_lng, samsara_incident_url, last_checked_at")
    .eq("org_id", orgId)
    .eq("vehicle_id", vehicleId)
    .eq("idle_since", idleSince)
    .not("ended_at", "is", null)
    .maybeSingle();
  if (error) throw new Error(`idle_episodes ended: ${error.message}`);
  return (data as OpenEpisodeRow | null) ?? null;
}

/** The same stop taken up again: its end is undone (0677 keeps `ended_at` and `end_reason` null together). */
export async function reopenEpisode(admin: SupabaseClient, orgId: string, id: string, now: string): Promise<boolean> {
  const { data, error } = await admin
    .from("idle_episodes")
    .update({ ended_at: null, end_reason: null, last_checked_at: now, updated_at: now })
    .eq("org_id", orgId)
    .eq("id", id)
    .not("ended_at", "is", null)
    .select("id");
  if (error) throw new Error(`idle_episodes reopen: ${error.message}`);
  return (data ?? []).length > 0;
}

export async function endEpisode(admin: SupabaseClient, orgId: string, id: string, reason: IdleEpisodeEndReason, now: string): Promise<void> {
  const { error } = await admin
    .from("idle_episodes")
    .update({ ended_at: now, end_reason: reason, last_checked_at: now, updated_at: now })
    .eq("org_id", orgId)
    .eq("id", id)
    .is("ended_at", null);
  if (error) throw new Error(`idle_episodes end: ${error.message}`);
}

export interface EpisodeCheck {
  now: string;
  idleMinutes: number;
  decision: IdleEpisodeDecision;
  holdReason: string | null;
  samsaraDriverId: string | null;
  driverId: string | null;
  incidentUrl: string | null;
}

/** The minute's check: how long, the latest decision and why, who, and Samsara's incident when one fired. */
export async function recordEpisodeCheck(admin: SupabaseClient, orgId: string, id: string, c: EpisodeCheck): Promise<void> {
  const { error } = await admin
    .from("idle_episodes")
    .update({
      // Advanced only by a minute that saw the truck on a live sample: it is what bounds an engine blip no
      // minute saw (Q-IT10, `episodeStep`), and a stale sample says nothing about when the engine was idling.
      ...(c.holdReason === "stale_position" ? {} : { last_checked_at: c.now }),
      idle_minutes: Math.max(0, Math.floor(c.idleMinutes)),
      decision: c.decision,
      hold_reason: c.holdReason,
      samsara_driver_id: c.samsaraDriverId,
      driver_id: c.driverId,
      samsara_incident_url: c.incidentUrl,
      updated_at: c.now,
    })
    .eq("org_id", orgId)
    .eq("id", id);
  if (error) throw new Error(`idle_episodes check: ${error.message}`);
}

/**
 * Texts already decided for these episodes, every mode. A FAILED one counts for the sequence too: its kind
 * is spent (one row per kind, 0677), so the next minute never sends it again — a text the carrier refused
 * is shown as failed on the tab, not retried into a second message the driver may already have.
 */
export async function readEpisodeTexts(
  admin: SupabaseClient,
  orgId: string,
  episodeIds: readonly string[],
): Promise<Map<string, { kind: IdleTextKind; at: string; mode: IdleTextRowMode }[]>> {
  const out = new Map<string, { kind: IdleTextKind; at: string; mode: IdleTextRowMode }[]>();
  if (episodeIds.length === 0) return out;
  const { data, error } = await admin
    .from("idle_texts")
    .select("episode_id, kind, decided_at, mode")
    .eq("org_id", orgId)
    .in("episode_id", [...episodeIds])
    .limit(1000);
  if (error) throw new Error(`idle_texts by episode: ${error.message}`);
  for (const r of (data ?? []) as { episode_id: string; kind: IdleTextKind; decided_at: string; mode: IdleTextRowMode }[]) {
    out.set(r.episode_id, [...(out.get(r.episode_id) ?? []), { kind: r.kind, at: r.decided_at, mode: r.mode }]);
  }
  return out;
}

/**
 * Each driver's idle texts in the last 24 hours, across every stop (the per-driver cap and gap). A rolling
 * day rather than the carrier's calendar day: it can only hold a text the calendar would have let go,
 * never the other way round.
 */
export async function readDriverTextTimes(
  admin: SupabaseClient,
  orgId: string,
  driverIds: readonly string[],
  sinceIso: string,
  /** Default: every text that was not refused (Watch's would-texts too). The idling world asks for `sent` only. */
  modes: readonly IdleTextRowMode[] = ["watch", "sent"],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (driverIds.length === 0) return out;
  const { data, error } = await admin
    .from("idle_texts")
    .select("driver_id, decided_at")
    .eq("org_id", orgId)
    .in("driver_id", [...driverIds])
    .in("mode", [...modes])
    .gte("decided_at", sinceIso)
    .limit(1000);
  if (error) throw new Error(`idle_texts by driver: ${error.message}`);
  for (const r of (data ?? []) as { driver_id: string; decided_at: string }[]) {
    out.set(r.driver_id, [...(out.get(r.driver_id) ?? []), r.decided_at]);
  }
  return out;
}

export type IdleTextRowMode = "watch" | "sent" | "failed";

export interface IdleTextRow {
  episodeId: string;
  driverId: string | null;
  kind: IdleTextKind;
  /** watch: what Watch WOULD have sent; sent / failed: what On sent, and the line's answer. */
  mode: IdleTextRowMode;
  phone: string | null;
  body: string;
  /** Why a send failed, in the line's words. */
  error?: string | null;
  now: string;
}

/**
 * Record a text decided for a stop (D-IT7): watched, sent or failed. False when this episode already has
 * that kind — a repeated decision is a no-op.
 */
export async function recordIdleText(admin: SupabaseClient, orgId: string, t: IdleTextRow): Promise<boolean> {
  const { error } = await admin.from("idle_texts").insert({
    org_id: orgId,
    episode_id: t.episodeId,
    driver_id: t.driverId,
    kind: t.kind,
    mode: t.mode,
    // idle_texts.phone holds a US number or nothing (0677's CHECK); a number we could not text is not one.
    phone: t.phone && /^\+1[2-9]\d{9}$/.test(t.phone) ? t.phone : null,
    body: t.body,
    error: t.mode === "failed" ? (t.error ?? "Not sent.").slice(0, 500) : null,
    decided_at: t.now,
  });
  if (isUniqueViolation(error)) return false;
  if (error) throw new Error(`idle_texts ${t.mode}: ${error.message}`);
  return true;
}

export interface IdleTruck {
  id: string;
  unitNumber: string;
  samsaraVehicleId: string | null;
  hasApu: boolean | null;
  /** OEM optimized idle (0048): the idling worker's `equipment.has_optimized_idle` (ORC-I1); the gate does not read it. */
  hasOptimizedIdle: boolean | null;
}

export async function readIdleTrucks(admin: SupabaseClient, orgId: string, vehicleIds: readonly string[]): Promise<Map<string, IdleTruck>> {
  const out = new Map<string, IdleTruck>();
  if (vehicleIds.length === 0) return out;
  const { data, error } = await admin
    .from("vehicles")
    .select("id, unit_number, samsara_vehicle_id, has_apu, has_optimized_idle")
    .eq("org_id", orgId)
    .in("id", [...vehicleIds]);
  if (error) throw new Error(`vehicles for idle texts: ${error.message}`);
  for (const v of (data ?? []) as { id: string; unit_number: string; samsara_vehicle_id: string | null; has_apu: boolean | null; has_optimized_idle: boolean | null }[]) {
    out.set(v.id, { id: v.id, unitNumber: v.unit_number, samsaraVehicleId: v.samsara_vehicle_id, hasApu: v.has_apu, hasOptimizedIdle: v.has_optimized_idle });
  }
  return out;
}

export interface IdleDriver {
  id: string;
  phone: string | null;
}

/** Our drivers by their Samsara id: who to text, and at which number on the roster. */
export async function readIdleDrivers(admin: SupabaseClient, orgId: string, samsaraDriverIds: readonly string[]): Promise<Map<string, IdleDriver>> {
  const out = new Map<string, IdleDriver>();
  if (samsaraDriverIds.length === 0) return out;
  const { data, error } = await admin
    .from("drivers")
    .select("id, phone, samsara_driver_id")
    .eq("org_id", orgId)
    .in("samsara_driver_id", [...samsaraDriverIds]);
  if (error) throw new Error(`drivers for idle texts: ${error.message}`);
  for (const d of (data ?? []) as { id: string; phone: string | null; samsara_driver_id: string }[]) {
    out.set(d.samsara_driver_id, { id: d.id, phone: d.phone });
  }
  return out;
}
