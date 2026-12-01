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
  stateFromFormattedLocation,
  type IdleTextFacts,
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
import { getCarrierIdentity } from "../modules/org/index.js";
import { gatherIdleFacts } from "./idleTextsFacts.js";
import { sendIdleText } from "./idleTextsSend.js";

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

/** The gate's facts for an episode still under 20 minutes: the gate answers `counting` from the episode alone. */
function countingFacts(l: Live, textsSent: IdleTextFacts["episode"]["textsSent"], now: Date): IdleTextFacts {
  return {
    now,
    episode: {
      idleSince: l.episode.idle_since,
      startedAt: { lat: l.episode.started_lat, lng: l.episode.started_lng },
      latest: { lat: l.position.lat, lng: l.position.lng, sampledAt: l.position.sampled_at, engineState: l.position.engine_state, speedMph: l.position.speed_mph },
      textsSent,
      state: l.state,
    },
    hos: null,
    incidentDriverId: null,
    stops: [],
    yards: [],
    airTempF: null,
    hasApu: null,
    ptoActive: null,
    driver: null,
  };
}

/**
 * ── WATCH JUDGES THE RULES AS IF THE NUMBER HAD AGREED ──────────────────────────────────────────────
 * The consent that lets a number be texted is recorded once the driver line's carrier filing covers
 * these texts (D-IT10) — none exists today. Judged with the real consent, every Watch episode would stop
 * at "no consent" and the week's review (D-IT9: 30 would-texts, 30 holds) would have nothing to read.
 * So Watch answers "would we text this driver once they agree": a number with no consent counts as
 * agreed, a STOP still holds (that driver will not be texted however long we watch), and every other
 * check is the real one. The row keeps the phone only when the consent is real (see the call site).
 * On mode (IT5) judges the real consent; this function is Watch's only.
 */
function watchFacts(f: IdleTextFacts): IdleTextFacts {
  if (!f.driver || f.driver.consent !== "none") return f;
  return { ...f, driver: { ...f.driver, consent: "agreed" } };
}

/**
 * One org's minute. Watch records the text it would send; On sends it, after the live re-check (D-IT5),
 * through the driver line — and judges the number's REAL consent (`watchFacts` is Watch's only). On can be
 * set only while the driver number is set up on the server (the switch's route refuses it otherwise), and
 * the line refuses a send when it is not, so a hand-edited "on" without a line records failures, not texts.
 */
export async function runIdleTexts(admin: SupabaseClient, env: Env, orgId: string, now: Date): Promise<IdleTextsResult> {
  const mode = await readIdleTextMode(admin, orgId);
  const r: IdleTextsResult = { mode, opened: 0, resumed: 0, ended: 0, checked: 0, wouldText: 0, texted: 0, failed: 0, stoppedBeforeText: 0 };
  if (mode === "off") return r;

  const { rows } = await readVehiclePositions(admin, orgId);
  const positions = new Map(rows.map((p) => [p.vehicle_id, p]));
  const live = await stepEpisodes(admin, orgId, positions, now, r);
  if (live.length === 0) return r;

  const texts = await readEpisodeTexts(admin, orgId, live.map((l) => l.episode.id));
  const minutes = (l: Live) => (now.getTime() - Date.parse(l.episode.idle_since)) / 60_000;
  const due = live.filter((l) => minutes(l) >= IDLE_TEXT_FIRST_AT_MIN);
  const facts = await gatherIdleFacts(admin, env, orgId, due.map((l) => ({ ...l, textsSent: texts.get(l.episode.id) ?? [] })), now);
  const carrier = due.length > 0 ? await carrierName(admin, orgId) : "";

  for (const l of live) {
    const sent = texts.get(l.episode.id) ?? [];
    const f = facts.get(l.episode.id);
    let answer = idleTextDecision(f ? (mode === "on" ? f.facts : watchFacts(f.facts)) : countingFacts(l, sent, now));
    // A failed text spent its kind but reached nobody: the stop is not "Texted" on its account.
    let decided = sent.filter((t) => t.mode !== "failed").length;
    if ("send" in answer && f) {
      const body = idleTextMessage(carrier, f.truck?.unitNumber ?? "", minutes(l), answer.send);
      if (mode === "on" && f.facts.driver?.phone) {
        const out = await sendIdleText(
          admin,
          env,
          orgId,
          { episodeId: l.episode.id, startedAt: { lat: l.episode.started_lat, lng: l.episode.started_lng }, samsaraVehicleId: f.truck?.samsaraVehicleId ?? null, driverId: f.driverId, phone: f.facts.driver.phone, kind: answer.send, body },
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
