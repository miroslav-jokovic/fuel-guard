/**
 * The warning collector (WARNING-DESK-PLAN WD2, D-WD2/D-WD4/D-WD5). Reads the six Samsara sources the
 * desk counts and writes them, in one shape, to `samsara_warnings` (0653). Read-only against Samsara;
 * writes nothing but its own staging table and its own cursors.
 *
 * ── POLLING, NOT WEBHOOKS ────────────────────────────────────────────────────────────────────────
 * 5 of the account's 17 alert configurations have two conditions, and Samsara sends webhooks only for
 * single-condition alerts; a webhook is retried five times and then dropped. A watermark that only
 * moves after its rows are written loses nothing across an outage, and needs no Samsara setting.
 *
 * ── THE WATERMARKS ───────────────────────────────────────────────────────────────────────────────
 * One per source in `samsara_feed_cursors` (feed `warnings:<source>`), holding the ISO time the last
 * SUCCESSFUL read of that source started. The next read starts there less OVERLAP_MS — a re-read
 * refreshes rows in place (unique `(org_id, source, source_key)`), so an overlap can never duplicate.
 * A source that fails keeps its watermark and is re-read next tick; the others still advance. The run
 * then throws, so the job is recorded failed rather than "done" with a hole in it.
 *
 * ── HOW FAR BACK THE FIRST RUN READS ─────────────────────────────────────────────────────────────
 * Seven days — the longest default window, so the Nth-time counts are right on day one (D-WD17).
 * Defects reach back 180 days, because a defect reported months ago and never fixed is exactly what the
 * desk is for, and it is not "updated" again until someone fixes it (44 of 46 open defects were older
 * than three days on 2026-11-26).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { FIXED_RULES, type AlertConfigurationSummary, type TruckFaultCode, type WarningSource } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { loadSamsaraToken } from "../lib/samsaraToken.js";
import { readFeedCursor, persistFeedCursorQuietly } from "../lib/feedCursor.js";
import { NoSamsaraTokenError } from "../samsaraVehicleSync.js";
import {
  fetchAlertConfigurations,
  fetchAlertIncidents,
  fetchAtisReadings,
  fetchDefects,
  fetchFaultCodes,
  fetchHosViolations,
  fetchSafetyEvents,
  type WarningFetchContext,
} from "./warningFetch.js";
import { alertIncidentRow, defectRow, hosViolationRow, safetyEventRow, truckLamps, type WarningRow } from "./warningRows.js";
import { foldLampObservations, MERGE_GAP_MS, type Episode, type LampObservation } from "./lampEpisodes.js";
import { findHaulers, HAULER_WINDOW_MS, type HaulerAnswer } from "./atisHauler.js";

const DAY_MS = 86_400_000;
export const OVERLAP_MS = 15 * 60_000;
export const FIRST_RUN_DAYS = 7;
export const DEFECT_FIRST_RUN_DAYS = 180;
/** HOS logs are certified late: every read re-reads the last two days, at most hourly. */
export const HOS_REREAD_MS = 2 * DAY_MS;
export const HOS_MIN_INTERVAL_MS = 3_600_000;
const WRITE_BATCH = 500;

export interface WarningsSyncOptions {
  now: Date;
  /** The sources the desk's rules have switched on. */
  sources: ReadonlySet<WarningSource>;
  /** Alert configurations whose rule is on — only their incidents are collected (idling is not). */
  alertConfigs: readonly AlertConfigurationSummary[];
  /** Injected in tests. */
  fetchImpl?: typeof fetch;
  tokenOverride?: string;
}

export interface SourceResult {
  fetched: number;
  written: number;
  refused: number;
  skipped?: string;
  error?: string;
  /** ATIS only: lamp episodes whose truck was looked up this tick (atisHauler.ts). */
  haulers?: number;
}

export type WarningsSyncResult = Partial<Record<WarningSource, SourceResult>>;

const feedName = (s: WarningSource) => `warnings:${s}`;

async function writeRows(admin: SupabaseClient, rows: WarningRow[]): Promise<number> {
  for (let i = 0; i < rows.length; i += WRITE_BATCH) {
    const { error } = await admin
      .from("samsara_warnings")
      .upsert(rows.slice(i, i + WRITE_BATCH), { onConflict: "org_id,source,source_key" });
    if (error) throw new Error(`samsara_warnings write: ${error.message}`);
  }
  return rows.length;
}

/** Parse, drop what refused, write. */
async function parseAndWrite(admin: SupabaseClient, items: unknown[], parse: (raw: unknown) => WarningRow | null): Promise<SourceResult> {
  const rows: WarningRow[] = [];
  let refused = 0;
  for (const raw of items) {
    const row = parse(raw);
    if (row) rows.push(row);
    else refused += 1;
  }
  // The same key twice in one batch is refused by Postgres ("cannot affect row a second time").
  const unique = [...new Map(rows.map((r) => [r.source_key, r])).values()];
  return { fetched: items.length, written: await writeRows(admin, unique), refused };
}

/** What an ATIS row already holds that a re-fold must not erase: the truck found for it, and why. */
interface AtisCarry {
  vehicleSamsaraId: string | null;
  detail: Record<string, unknown>;
}

/** The latest episode per entity for a lamp source — the state new readings are folded onto. */
async function latestEpisodes(
  admin: SupabaseClient,
  orgId: string,
  source: "atis" | "lamp",
  sinceIso: string,
): Promise<{ episodes: Episode[]; carry: Map<string, AtisCarry> }> {
  const entityCol = source === "atis" ? "trailer_samsara_id" : "vehicle_samsara_id";
  const { data, error } = await admin
    .from("samsara_warnings")
    .select(`source_key, kind, ${entityCol}, vehicle_samsara_id, detail, happened_at, ended_at, still_active`)
    .eq("org_id", orgId)
    .eq("source", source)
    .or(`still_active.eq.true,ended_at.gte.${sinceIso}`)
    .order("happened_at", { ascending: true });
  if (error) throw new Error(`samsara_warnings episodes: ${error.message}`);
  const latest = new Map<string, Episode>();
  const carry = new Map<string, AtisCarry>();
  for (const r of (data ?? []) as Record<string, unknown>[]) {
    const entityId = String(r[entityCol] ?? "");
    const lamp = String(r.kind);
    if (!entityId) continue;
    latest.set(`${entityId}\u0000${lamp}`, {
      key: String(r.source_key),
      entityId,
      lamp,
      startedAt: new Date(Date.parse(String(r.happened_at))).toISOString(),
      endedAt: r.ended_at ? new Date(Date.parse(String(r.ended_at))).toISOString() : null,
      active: r.still_active === true,
    });
    carry.set(String(r.source_key), {
      vehicleSamsaraId: (r.vehicle_samsara_id as string | null) ?? null,
      detail: (r.detail as Record<string, unknown> | null) ?? {},
    });
  }
  return { episodes: [...latest.values()], carry };
}

const LAMP_LABEL: Record<string, string> = {
  atis: "Trailer tire losing air (ATIS lamp on)",
  lamp_stop: "Red STOP lamp on",
  lamp_amber: "Check-engine lamp on",
};

function episodeRow(
  orgId: string,
  source: "atis" | "lamp",
  e: Episode,
  seenAt: string,
  unit: { name: string | null; codes: TruckFaultCode[] } | undefined,
  carried?: AtisCarry,
): WarningRow {
  return {
    org_id: orgId,
    source,
    source_key: e.key,
    kind: e.lamp,
    subject_kind: source === "atis" ? "trailer" : "truck",
    // ATIS: the truck found for the episode (atisHauler.ts) rides along every re-fold of the same row.
    vehicle_samsara_id: source === "lamp" ? e.entityId : (carried?.vehicleSamsaraId ?? null),
    trailer_samsara_id: source === "atis" ? e.entityId : null,
    driver_samsara_id: null,
    unit_name: unit?.name ?? null,
    driver_name: null,
    label: LAMP_LABEL[e.lamp] ?? e.lamp,
    happened_at: e.startedAt,
    ended_at: e.endedAt,
    still_active: e.active,
    samsara_url: null,
    detail: unit?.codes.length ? { codes: unit.codes } : (carried?.detail ?? {}),
    updated_at: seenAt,
  };
}

async function syncAtis(admin: SupabaseClient, ctx: WarningFetchContext, orgId: string, fromMs: number, nowMs: number, seenAt: string): Promise<SourceResult> {
  const readings = await fetchAtisReadings(ctx, fromMs, nowMs);
  const { episodes, carry } = await latestEpisodes(admin, orgId, "atis", new Date(fromMs - MERGE_GAP_MS).toISOString());
  const changed = foldLampObservations(episodes, readings.map((r) => ({ entityId: r.entityId, lamp: "atis", at: r.at, on: r.on })));
  const written = await writeRows(admin, changed.map((e) => episodeRow(orgId, "atis", e, seenAt, undefined, carry.get(e.key))));
  return { fetched: readings.length, written, refused: 0, haulers: await recordAtisHaulers(admin, ctx, orgId, nowMs, seenAt) };
}

/** How far back an episode's truck is still looked up: the briefing's day, and the day before it. */
export const HAULER_LOOKBACK_MS = 2 * DAY_MS;
/** The desk's ATIS rule: a lamp on for less than this is not a leak, so nobody needs its truck. */
const ATIS_MIN_MS = (FIXED_RULES.find((r) => r.key === "atis")?.minDurationMinutes ?? 0) * 60_000;

/**
 * Find and record the truck each recent ATIS episode's trailer was with when its lamp came on (Q-BD1,
 * atisHauler.ts). Asked once per episode: the answer — a truck, or "none clearly with it" — is kept in
 * `detail.hauler`, and an episode is asked only once its window has fully passed. A Samsara failure here
 * leaves the episodes unasked for the next tick and never fails the ATIS read itself: the lamp is the
 * warning, the truck is its label.
 */
async function recordAtisHaulers(admin: SupabaseClient, ctx: WarningFetchContext, orgId: string, nowMs: number, seenAt: string): Promise<number> {
  const { data, error } = await admin
    .from("samsara_warnings")
    .select("source_key, trailer_samsara_id, happened_at, ended_at, detail")
    .eq("org_id", orgId)
    .eq("source", "atis")
    .is("vehicle_samsara_id", null)
    .is("detail->hauler", null)
    .gte("happened_at", new Date(nowMs - HAULER_LOOKBACK_MS).toISOString())
    .lte("happened_at", new Date(nowMs - HAULER_WINDOW_MS).toISOString())
    .order("happened_at", { ascending: true })
    .limit(500);
  if (error) throw new Error(`samsara_warnings haulers: ${error.message}`);
  const rows = ((data ?? []) as { source_key: string; trailer_samsara_id: string | null; happened_at: string; ended_at: string | null; detail: Record<string, unknown> | null }[])
    .filter((r) => r.trailer_samsara_id && (r.ended_at ? Date.parse(r.ended_at) : nowMs) - Date.parse(r.happened_at) >= ATIS_MIN_MS);
  if (rows.length === 0) return 0;
  const { data: trucks, error: trucksError } = await admin.from("vehicles").select("samsara_vehicle_id").eq("org_id", orgId).not("samsara_vehicle_id", "is", null);
  if (trucksError) throw new Error(`vehicles for haulers: ${trucksError.message}`);
  let answers: HaulerAnswer[];
  try {
    answers = await findHaulers(
      ctx,
      rows.map((r) => ({ key: r.source_key, trailerSamsaraId: r.trailer_samsara_id!, at: r.happened_at })),
      (trucks ?? []).map((t) => String(t.samsara_vehicle_id)),
    );
  } catch (e) {
    console.warn(`[warning-desk] ATIS truck lookup skipped this tick: ${e instanceof Error ? e.message : String(e)}`);
    return 0;
  }
  const detailOf = new Map(rows.map((r) => [r.source_key, r.detail ?? {}]));
  for (const a of answers) {
    const hauler = { checkedAt: seenAt, found: a.vehicleSamsaraId != null, coSamples: a.coSamples, confidence: a.confidence };
    const { error: writeError } = await admin
      .from("samsara_warnings")
      .update({ vehicle_samsara_id: a.vehicleSamsaraId, detail: { ...detailOf.get(a.key), hauler } })
      .eq("org_id", orgId)
      .eq("source", "atis")
      .eq("source_key", a.key);
    if (writeError) throw new Error(`samsara_warnings hauler write: ${writeError.message}`);
  }
  return answers.length;
}

async function syncEngineLamps(admin: SupabaseClient, ctx: WarningFetchContext, orgId: string, nowMs: number, seenAt: string): Promise<SourceResult> {
  const items = await fetchFaultCodes(ctx);
  const at = new Date(nowMs).toISOString();
  const units = new Map<string, { name: string | null; codes: TruckFaultCode[] }>();
  const observations: LampObservation[] = [];
  let refused = 0;
  for (const raw of items) {
    const l = truckLamps(raw);
    if (!l) {
      refused += 1;
      continue;
    }
    units.set(l.vehicleId, { name: l.name, codes: l.codes });
    observations.push({ entityId: l.vehicleId, lamp: "lamp_stop", at, on: l.stop });
    observations.push({ entityId: l.vehicleId, lamp: "lamp_amber", at, on: l.amber });
  }
  const { episodes } = await latestEpisodes(admin, orgId, "lamp", new Date(nowMs - MERGE_GAP_MS).toISOString());
  const changed = foldLampObservations(episodes, observations);
  const rows = changed.map((e) => episodeRow(orgId, "lamp", e, seenAt, units.get(e.entityId)));
  return { fetched: items.length, written: await writeRows(admin, rows), refused };
}

/**
 * One collector pass for one org. Each source runs on its own watermark; a failing source is
 * reported and re-read next tick, and the pass throws at the end so the job ledger shows it.
 */
export async function syncSamsaraWarnings(admin: SupabaseClient, env: Env, orgId: string, opts: WarningsSyncOptions): Promise<WarningsSyncResult> {
  const token = opts.tokenOverride ?? (await loadSamsaraToken(admin, env, orgId));
  if (!token) throw new NoSamsaraTokenError();
  const nowMs = opts.now.getTime();
  const seenAt = opts.now.toISOString();
  const result: WarningsSyncResult = {};
  const failures: string[] = [];

  const run = async (source: WarningSource, firstRunDays: number, work: (fromMs: number, ctx: WarningFetchContext) => Promise<SourceResult>, minIntervalMs = 0) => {
    if (!opts.sources.has(source)) return;
    const stored = await readFeedCursor(admin, orgId, feedName(source));
    const storedMs = stored ? Date.parse(stored) : NaN;
    if (Number.isFinite(storedMs) && nowMs - storedMs < minIntervalMs) {
      result[source] = { fetched: 0, written: 0, refused: 0, skipped: "not due" };
      return;
    }
    const first = !Number.isFinite(storedMs);
    const fromMs = first ? nowMs - firstRunDays * DAY_MS : storedMs - OVERLAP_MS;
    const ctx: WarningFetchContext = { env, token, priority: first ? "backfill" : "live", fetchImpl: opts.fetchImpl };
    try {
      result[source] = await work(fromMs, ctx);
      await persistFeedCursorQuietly(admin, orgId, feedName(source), seenAt);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      result[source] = { fetched: 0, written: 0, refused: 0, error: message };
      failures.push(`${source}: ${message}`);
    }
  };

  const byId = new Map(opts.alertConfigs.map((c) => [c.id, c]));
  await run("alert", FIRST_RUN_DAYS, async (fromMs, ctx) => {
    if (byId.size === 0) return { fetched: 0, written: 0, refused: 0, skipped: "no alert rule is on" };
    const items = await fetchAlertIncidents(ctx, [...byId.keys()], new Date(fromMs).toISOString());
    return parseAndWrite(admin, items, (raw) => {
      const config = byId.get(String((raw as { configurationId?: unknown }).configurationId));
      return config ? alertIncidentRow(raw, config, { orgId, seenAt }) : null;
    });
  });
  await run("safety", FIRST_RUN_DAYS, async (fromMs, ctx) =>
    parseAndWrite(admin, await fetchSafetyEvents(ctx, new Date(fromMs).toISOString()), (raw) => safetyEventRow(raw, { orgId, seenAt })),
  );
  await run("dvir", DEFECT_FIRST_RUN_DAYS, async (fromMs, ctx) =>
    parseAndWrite(admin, await fetchDefects(ctx, new Date(fromMs).toISOString()), (raw) => defectRow(raw, { orgId, seenAt })),
  );
  await run(
    "hos",
    FIRST_RUN_DAYS,
    async (fromMs, ctx) => {
      const start = Math.min(fromMs, nowMs - HOS_REREAD_MS);
      const items = await fetchHosViolations(ctx, new Date(start).toISOString(), seenAt);
      return parseAndWrite(admin, items, (raw) => hosViolationRow(raw, { orgId, seenAt }));
    },
    HOS_MIN_INTERVAL_MS,
  );
  await run("atis", FIRST_RUN_DAYS, (fromMs, ctx) => syncAtis(admin, ctx, orgId, fromMs, nowMs, seenAt));
  await run("lamp", 0, (_fromMs, ctx) => syncEngineLamps(admin, ctx, orgId, nowMs, seenAt));

  if (failures.length > 0) {
    const err = new Error(`warning sync: ${failures.join("; ")}`) as Error & { result?: WarningsSyncResult };
    err.result = result;
    throw err;
  }
  return result;
}

/**
 * The org's Samsara alert configurations, for the desk's rules (D-WD10). Read live each tick — one
 * request — so a configuration added, renamed or disabled in Samsara shows on the next tick.
 */
export async function readAlertConfigurations(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  opts: { fetchImpl?: typeof fetch; tokenOverride?: string } = {},
): Promise<AlertConfigurationSummary[]> {
  const token = opts.tokenOverride ?? (await loadSamsaraToken(admin, env, orgId));
  if (!token) throw new NoSamsaraTokenError();
  return fetchAlertConfigurations({ env, token, priority: "live", fetchImpl: opts.fetchImpl });
}
