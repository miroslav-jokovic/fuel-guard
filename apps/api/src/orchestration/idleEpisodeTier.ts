// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). The idle EPISODE tier: once a minute,
// Samsara's live positions open, keep and end each org's idle stops (IDLE-TEXTS-PLAN IT3, D-IT1–D-IT3), the
// orchestrator's `idling` playbook gets one run per open stop (ORC-P1), and then ONE sender has the stops' drivers
// (OPERATIONS-ORCHESTRATOR-PLAN D-ORC17, D-ORC45; step ORC-P2b). Composed from each owner's exported interface; no
// table is named here.
//
// ── WHY A TIER OF ITS OWN (D-ORC45) ──────────────────────────────────────────────────────────────────────
// Until ORC-P2b this minute was IDLE-TEXTS' tick, run only while IDLE-TEXTS' own switch was not `off`: turning idle
// texts off also took the playbook's signal away, and the playbook could never outlive the system it replaces.
// The stops are now stepped while EITHER needs them — idle texts not `off`, or the playbook not `off` and not
// stopped by the platform kill switch — and idle texts' gate (`judgeIdleStops`, idleTexts.ts) is one consumer of
// the stops, called only while the org has not handed idling over.
//
// ── THE HANDOVER IS ONE-WAY (Q-ORC18) ────────────────────────────────────────────────────────────────────
// `idlingHandedOver` (packages/shared ops/playbooks/idlingHandover.ts): the playbook past Watch NOW, or EVER
// (`playbookEverPastWatch`, the append-only promotions record). Handed over, every open stop is kept and recorded
// `handed_to_playbook` — the Idling tab still shows it — and idle texts judges, records and sends nothing in that
// org again: not after a demotion, the breaker, the org's cap or the kill switch. A kill switch that silences the
// playbook and wakes idle texts would be a partial kill switch.
//
// ── FAIL CLOSED, SIGNAL FIRST ────────────────────────────────────────────────────────────────────────
// The switches are read with the mode; if they cannot be read the stops are still stepped and the playbook's runs
// started (it never loses its signal), and then the minute throws before anyone is judged: whose drivers they are
// is unknown, so nobody is texted. The promotions record is read only when the current mode has not already
// answered, and a failed read throws the same way.
import type { SupabaseClient } from "@supabase/supabase-js";
import { episodeStep, idlingHandedOver, idlingPlaybook, orgPlaybookMode, resumesEndedEpisode, stateFromFormattedLocation } from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { endEpisode, openEpisode, readEndedEpisode, readIdleTextMode, readOpenEpisodes, recordEpisodeCheck, reopenEpisode, type IdleTextMode, type OpenEpisodeRow } from "../modules/idle/index.js";
import { playbookEverPastWatch, supabaseOpsStore, type OpsSwitches } from "../modules/ops/index.js";
import { NoSamsaraTokenError, readVehiclePositions, type VehiclePositionRow } from "../modules/samsara/index.js";
import { orgsToSync } from "../modules/samsara/lib/tierRunner.js";
import { judgeIdleStops } from "./idleTexts.js";
import { startIdlingRuns } from "./playbooks/idling/index.js";

/** Once a minute (D-IT2): the first text is due at 20 minutes, and a minute late is the precision asked for. */
export const IDLE_EPISODES_INTERVAL_MS = 60_000;
/** First tick after the deploy window (docs/MIGRATION-DISCIPLINE.md §the-deploy-window), as the desk's. */
const FIRST_DELAY_MS = 6 * 60_000;

export interface IdleMinuteResult {
  /** Idle texts' own switch (IDLE-TEXTS-PLAN): what its gate would do with stops that are still its own. */
  mode: IdleTextMode;
  opened: number;
  /** Ended stops taken up again: same idle instant, same place (`resumesEndedEpisode`). */
  resumed: number;
  ended: number;
  checked: number;
  wouldText: number;
  /** On: texts the line accepted, texts it refused, and texts the live re-check stopped (D-IT5). */
  texted: number;
  failed: number;
  stoppedBeforeText: number;
  /** Stops of an org that handed idling to the playbook (D-ORC45): kept, never judged by idle texts. */
  handedOver: number;
}

export type Live = { episode: OpenEpisodeRow; position: VehiclePositionRow; state: string | null };

/**
 * When each open stop's engine blip began (Q-IT10), from the minute that saw it On to the minute it idles
 * again. In memory, as the yard cache is: the tick runs in one process (the `general` lease). A restart
 * forgets it, and `episodeStep` then bounds the blip from the last Idle minute instead — shorter, so it
 * may leave a stop split, never join one the rule would not.
 */
const blipOnSince = new Map<string, string>();
/** Tests only: forget the blips, as a restart does. */
export const __resetBlipMemory = () => blipOnSince.clear();

/**
 * Step every open episode and every idling truck: end what stopped, open what qualifies, keep the rest.
 * Returns the episodes still open with the position that kept them open.
 */
async function stepEpisodes(admin: SupabaseClient, orgId: string, positions: Map<string, VehiclePositionRow>, now: Date, r: IdleMinuteResult): Promise<Live[]> {
  const nowIso = now.toISOString();
  const live: Live[] = [];
  const toOpen: VehiclePositionRow[] = [];
  const withEpisode = new Set<string>();

  for (const ep of await readOpenEpisodes(admin, orgId)) {
    // Two open episodes for one truck cannot both be its current stop; the newer one is (the older ends stale).
    if (withEpisode.has(ep.vehicle_id)) {
      await endEpisode(admin, orgId, ep.id, "stale", nowIso);
      r.ended += 1;
      continue;
    }
    withEpisode.add(ep.vehicle_id);
    const pos = positions.get(ep.vehicle_id) ?? null;
    const step = episodeStep(
      { idleSince: ep.idle_since, startedLat: ep.started_lat, startedLng: ep.started_lng, lastCheckedAt: ep.last_checked_at, blipOnSince: blipOnSince.get(ep.id) ?? null },
      pos ? asIdlePosition(pos) : null,
      now,
    );
    // A blip seen this minute keeps its Samsara On instant for the minute the engine idles again (Q-IT10);
    // the stop is neither judged nor recorded meanwhile, so `last_checked_at` stays the last Idle minute.
    if (step.kind === "pause") {
      if (pos?.engine_state_at) blipOnSince.set(ep.id, pos.engine_state_at);
      continue;
    }
    blipOnSince.delete(ep.id);
    if (step.kind === "continue" && pos) live.push({ episode: ep, position: pos, state: stateFromFormattedLocation(pos.formatted_location) });
    if (step.kind === "end") {
      await endEpisode(admin, orgId, ep.id, step.reason, nowIso);
      r.ended += 1;
      if (step.thenOpen && pos) toOpen.push(pos);
    }
  }
  for (const pos of positions.values()) {
    if (!withEpisode.has(pos.vehicle_id) && episodeStep(null, asIdlePosition(pos), now).kind === "open") toOpen.push(pos);
  }
  for (const pos of toOpen) {
    const state = stateFromFormattedLocation(pos.formatted_location);
    const row = await openEpisode(admin, orgId, { vehicleId: pos.vehicle_id, idleSince: pos.engine_state_at!, lat: pos.lat, lng: pos.lng, state, now: nowIso });
    if (row) {
      r.opened += 1;
      live.push({ episode: row, position: pos, state });
      continue;
    }
    // The instant already has a row. Open, another tick has it; ended by a gap in the data with the truck
    // still standing there, it is the same stop and resumes (`resumesEndedEpisode`).
    const ended = await readEndedEpisode(admin, orgId, pos.vehicle_id, pos.engine_state_at!);
    if (!ended || !resumesEndedEpisode({ idleSince: ended.idle_since, startedLat: ended.started_lat, startedLng: ended.started_lng }, asIdlePosition(pos), now)) continue;
    if (!(await reopenEpisode(admin, orgId, ended.id, nowIso))) continue;
    r.resumed += 1;
    live.push({ episode: ended, position: pos, state });
  }
  return live;
}

const asIdlePosition = (p: VehiclePositionRow) => ({
  lat: p.lat,
  lng: p.lng,
  speedMph: p.speed_mph,
  sampledAt: p.sampled_at,
  engineState: p.engine_state,
  engineStateAt: p.engine_state_at,
});

/** One org's minute: step the stops, start the playbook's runs, then hand the stops to the org's one sender (header). */
export async function runIdleMinute(admin: SupabaseClient, env: Env, orgId: string, now: Date): Promise<IdleMinuteResult> {
  const [mode, sw] = await Promise.all([readIdleTextMode(admin, orgId), readSwitches(admin, orgId)]);
  const r: IdleMinuteResult = { mode, opened: 0, resumed: 0, ended: 0, checked: 0, wouldText: 0, texted: 0, failed: 0, stoppedBeforeText: 0, handedOver: 0 };
  // Unknown switches step the stops (the playbook may need them) and then decide nothing (header).
  const playbookOn = sw instanceof Error || (!sw.globalDisabled && orgPlaybookMode(sw.playbookMode, sw.orgCap) !== "off");
  if (mode === "off" && !playbookOn) return r;

  const { rows } = await readVehiclePositions(admin, orgId);
  const positions = new Map(rows.map((p) => [p.vehicle_id, p]));
  const live = await stepEpisodes(admin, orgId, positions, now, r);
  await detectIdlingRuns(admin, orgId, live);
  if (live.length === 0) return r;
  if (sw instanceof Error) throw sw;

  if (idlingHandedOver(sw, false) || (await playbookEverPastWatch(admin, orgId, idlingPlaybook.key))) {
    for (const l of live) {
      await recordEpisodeCheck(admin, orgId, l.episode.id, {
        now: now.toISOString(), idleMinutes: (now.getTime() - Date.parse(l.episode.idle_since)) / 60_000, decision: "held", holdReason: "handed_to_playbook",
        samsaraDriverId: null, driverId: null, incidentUrl: l.episode.samsara_incident_url,
      });
      r.handedOver += 1;
      r.checked += 1;
    }
    return r;
  }
  if (mode !== "off") await judgeIdleStops(admin, env, orgId, mode, live, now, r);
  return r;
}

/** The runner's own read of the playbook's switches (`OpsStore.readSwitches`), or the error that stopped it. */
async function readSwitches(admin: SupabaseClient, orgId: string): Promise<OpsSwitches | Error> {
  try {
    return await supabaseOpsStore(admin).readSwitches(orgId, idlingPlaybook.key);
  } catch (e) {
    return e instanceof Error ? e : new Error(String(e));
  }
}

/**
 * ORC-P1: the orchestrator's `idling` playbook gets one run per stop IDLE-TEXTS judges, in Watch (D-ORC21.1).
 * Here, after `stepEpisodes`, because only this minute knows which stops are open. Its failure is logged and
 * never stops the minute: until the org hands idling over, IDLE-TEXTS is the system of record and the playbook
 * the shadow.
 */
async function detectIdlingRuns(admin: SupabaseClient, orgId: string, live: readonly Live[]): Promise<void> {
  try {
    await startIdlingRuns(supabaseOpsStore(admin), orgId, live.map((l) => ({ episodeId: l.episode.id, vehicleId: l.episode.vehicle_id, idleSince: l.episode.idle_since })));
  } catch (e) {
    console.error(`[idle-episodes] idling playbook detector failed for org ${orgId}:`, e instanceof Error ? e.message : e);
  }
}

/**
 * The minute tick. Like the live-positions tier it writes no job-ledger row per run — 1,440 rows a day to
 * say a minute passed — and its freshness stamp is each episode's own `last_checked_at`. It runs in one
 * process fleet-wide (the `general` lane's lease, docs/WORKER-DEPLOYMENT.md) and never overlaps itself.
 */
export function startIdleEpisodeScheduler(env: Env): void {
  if (env.SAMSARA_SYNC_HOURS === 0) return; // the Samsara kill switch stops this tier too
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const admin = getSupabaseAdmin(env);
      for (const orgId of await orgsToSync(admin, env)) {
        try {
          const r = await runIdleMinute(admin, env, orgId, new Date());
          if (r.opened || r.ended || r.wouldText) {
            console.log(`[idle-episodes] org ${orgId} (${r.mode}): ${r.opened} opened, ${r.ended} ended, ${r.checked} checked, ${r.wouldText} would text`);
          }
        } catch (e) {
          if (e instanceof NoSamsaraTokenError) continue;
          console.error(`[idle-episodes] org ${orgId} failed:`, e instanceof Error ? e.message : e);
        }
      }
    } catch (e) {
      console.error("[idle-episodes] tick failed:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, FIRST_DELAY_MS);
  setInterval(tick, IDLE_EPISODES_INTERVAL_MS);
  console.log("[idle-episodes] enabled — idle episodes every minute, for idle texts or the idling playbook");
}
