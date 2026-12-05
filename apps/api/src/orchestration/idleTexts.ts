// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). The idle-text detector's minute
// tick (docs/plans/maintenance/IDLE-TEXTS-PLAN.md IT3, D-IT1–D-IT3): Samsara's live positions open and
// end the episodes, the gate (`idleTextDecision`) judges each one, and in Watch mode the text it WOULD
// send is recorded — nothing reaches a phone. Composed from each owner's exported interface; no table is
// named here.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  episodeDecision,
  episodeStep,
  IDLE_TEXT_FIRST_AT_MIN,
  idleTextDecision,
  idleTextMessage,
  resumesEndedEpisode,
  smsZonesFor,
  stateFromFormattedLocation,
} from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { NoSamsaraTokenError, readVehiclePositions, type VehiclePositionRow } from "../modules/samsara/index.js";
import { orgsToSync } from "../modules/samsara/lib/tierRunner.js";
import {
  endEpisode,
  openEpisode,
  readEpisodeTexts,
  readEndedEpisode,
  readIdleTextMode,
  readOpenEpisodes,
  reopenEpisode,
  recordEpisodeCheck,
  recordIdleText,
  type OpenEpisodeRow,
} from "../modules/idle/index.js";
import { supabaseOpsStore, type OpsStore } from "../modules/ops/index.js";
import { getCarrierIdentity } from "../modules/org/index.js";
import { countingFacts, gatherIdleFacts, watchFacts } from "./idleTextsFacts.js";
import { startIdlingRuns } from "./playbooks/idling/index.js";
import { sendIdleText } from "./idleTextsSend.js";
import { readIdleTextsHandover } from "./idleTextsHandover.js";

/** Once a minute (D-IT2): the first text is due at 20 minutes, and a minute late is the precision asked for. */
export const IDLE_TEXTS_INTERVAL_MS = 60_000;
/** First tick after the deploy window (docs/MIGRATION-DISCIPLINE.md §the-deploy-window), as the desk's. */
const FIRST_DELAY_MS = 6 * 60_000;

export interface IdleTextsResult {
  mode: "off" | "watch" | "on";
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
  /** D-ORC45: the idling worker owns this org's idle messages; nothing was sent or recorded as a text. */
  handedOver: boolean;
}

type Live = { episode: OpenEpisodeRow; position: VehiclePositionRow; state: string | null };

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
async function stepEpisodes(admin: SupabaseClient, orgId: string, positions: Map<string, VehiclePositionRow>, now: Date, r: IdleTextsResult): Promise<Live[]> {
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

/**
 * One org's minute. Watch records the text it would send; On sends it, after the live re-check (D-IT5),
 * through the driver line — and judges the number's REAL consent (`watchFacts` is Watch's only). On can be
 * set only while the driver number is set up on the server (the switch's route refuses it otherwise), and
 * the line refuses a send when it is not, so a hand-edited "on" without a line records failures, not texts.
 */
export async function runIdleTexts(admin: SupabaseClient, env: Env, orgId: string, now: Date): Promise<IdleTextsResult> {
  const mode = await readIdleTextMode(admin, orgId);
  const store = supabaseOpsStore(admin);
  // D-ORC45: once the idling worker may act here, IDLE-TEXTS sends nothing, for good (`idleTextsHandover.ts`).
  const handover = await readIdleTextsHandover(store, orgId, now);
  const r: IdleTextsResult = { mode, opened: 0, resumed: 0, ended: 0, checked: 0, wouldText: 0, texted: 0, failed: 0, stoppedBeforeText: 0, handedOver: handover.handedOver };
  // D-ORC45's signal: the episodes are the worker's too, so they stop only when BOTH switches are off. IDLE-TEXTS
  // switched off under a working worker keeps the stops stepping and judges nothing (below).
  if (mode === "off" && handover.playbookOff) return r;

  const { rows } = await readVehiclePositions(admin, orgId);
  const positions = new Map(rows.map((p) => [p.vehicle_id, p]));
  const live = await stepEpisodes(admin, orgId, positions, now, r);
  await detectIdlingRuns(store, orgId, live);
  if (mode === "off" || live.length === 0) return r;

  const texts = await readEpisodeTexts(admin, orgId, live.map((l) => l.episode.id));
  const minutes = (l: Live) => (now.getTime() - Date.parse(l.episode.idle_since)) / 60_000;
  const due = live.filter((l) => minutes(l) >= IDLE_TEXT_FIRST_AT_MIN);
  const facts = await gatherIdleFacts(admin, env, orgId, due.map((l) => ({ ...l, textsSent: texts.get(l.episode.id) ?? [] })), now);
  const carrier = due.length > 0 ? await carrierName(admin, orgId) : "";

  for (const l of live) {
    const sent = texts.get(l.episode.id) ?? [];
    const f = facts.get(l.episode.id);
    let answer = idleTextDecision(f ? (mode === "on" ? f.facts : watchFacts(f.facts)) : countingFacts(l, sent, now));
    // Handed over: the stop is still judged and shown, but no text is sent or recorded as one, in Watch or On.
    if ("send" in answer && handover.handedOver) answer = { hold: "handed_to_playbook" };
    // A failed text spent its kind but reached nobody: the stop is not "Texted" on its account.
    let decided = sent.filter((t) => t.mode !== "failed").length;
    if ("send" in answer && f) {
      const body = idleTextMessage(carrier, f.truck?.unitNumber ?? "", minutes(l), answer.send);
      // The minute's handover read is up to a minute old by this send (the gather, Samsara's call, earlier sends):
      // a real text re-reads it first, so a worker switched up mid-minute is never doubled by a send IDLE-TEXTS had
      // already decided (quality audit 2026-12-04, P). Watch sends nothing, so it keeps the minute's read.
      if (mode === "on" && f.facts.driver?.phone && (await readIdleTextsHandover(store, orgId, now)).handedOver) {
        answer = { hold: "handed_to_playbook" };
      } else if (mode === "on" && f.facts.driver?.phone) {
        const out = await sendIdleText(
          admin,
          env,
          orgId,
          { episodeId: l.episode.id, startedAt: { lat: l.episode.started_lat, lng: l.episode.started_lng }, samsaraVehicleId: f.truck?.samsaraVehicleId ?? null, driverId: f.driverId, phone: f.facts.driver.phone, kind: answer.send, body, zones: smsZonesFor(l.state) },
          now,
        );
        if (out.kind === "held") {
          answer = { hold: out.hold };
          if (out.hold === "stopped_before_text") r.stoppedBeforeText += 1;
        } else if (out.kind === "failed") {
          answer = { hold: "send_failed" };
          if (out.recorded) r.failed += 1;
        } else if (out.recorded) {
          decided += 1;
          r.texted += 1;
        }
      } else {
        // The number is kept only when it really agreed (0677: null in Watch while no consent exists).
        const phone = f.facts.driver?.consent === "agreed" ? f.facts.driver.phone : null;
        if (await recordIdleText(admin, orgId, { episodeId: l.episode.id, driverId: f.driverId, kind: answer.send, mode: "watch", phone, body, now: now.toISOString() })) {
          decided += 1;
          r.wouldText += 1;
        }
      }
    }
    const { decision, holdReason } = episodeDecision(answer, decided, mode);
    await recordEpisodeCheck(admin, orgId, l.episode.id, {
      now: now.toISOString(),
      idleMinutes: minutes(l),
      decision,
      holdReason,
      samsaraDriverId: f?.samsaraDriverId ?? null,
      driverId: f?.driverId ?? null,
      incidentUrl: f?.incidentUrl ?? l.episode.samsara_incident_url,
    });
    r.checked += 1;
  }
  return r;
}

/**
 * ORC-P1: the orchestrator's `idling` playbook gets one run per stop IDLE-TEXTS judges, in Watch (D-ORC21.1).
 * Here, after `stepEpisodes`, because only this minute knows which stops are open. Its failure is logged and
 * never stops IDLE-TEXTS: during the parity week IDLE-TEXTS is the system of record, the playbook the shadow.
 */
async function detectIdlingRuns(store: OpsStore, orgId: string, live: readonly Live[]): Promise<void> {
  try {
    await startIdlingRuns(store, orgId, live.map((l) => ({ episodeId: l.episode.id, vehicleId: l.episode.vehicle_id, idleSince: l.episode.idle_since })));
  } catch (e) {
    console.error(`[idle-texts] idling playbook detector failed for org ${orgId}:`, e instanceof Error ? e.message : e);
  }
}

async function carrierName(admin: SupabaseClient, orgId: string): Promise<string> {
  const c = await getCarrierIdentity(admin, orgId);
  return "name" in c ? c.name : "";
}

/**
 * The minute tick. Like the live-positions tier it writes no job-ledger row per run — 1,440 rows a day to
 * say a minute passed — and its freshness stamp is each episode's own `last_checked_at`. It runs in one
 * process fleet-wide (the `general` lane's lease, docs/WORKER-DEPLOYMENT.md) and never overlaps itself.
 */
export function startIdleTextsScheduler(env: Env): void {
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
          const r = await runIdleTexts(admin, env, orgId, new Date());
          if (r.opened || r.ended || r.wouldText) {
            console.log(`[idle-texts] org ${orgId} (${r.mode}): ${r.opened} opened, ${r.ended} ended, ${r.checked} checked, ${r.wouldText} would text`);
          }
        } catch (e) {
          if (e instanceof NoSamsaraTokenError) continue;
          console.error(`[idle-texts] org ${orgId} failed:`, e instanceof Error ? e.message : e);
        }
      }
    } catch (e) {
      console.error("[idle-texts] tick failed:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, FIRST_DELAY_MS);
  setInterval(tick, IDLE_TEXTS_INTERVAL_MS);
  console.log("[idle-texts] enabled — idle episodes every minute (Watch: nothing is sent)");
}
