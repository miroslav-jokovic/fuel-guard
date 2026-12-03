// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). The idle-text detector's facts
// (IDLE-TEXTS-PLAN IT3, D-IT4): Samsara's live facts, the dispatch board's load plans, the roster's trucks
// and drivers, and the driver line's consent, gathered for the episodes the gate is about to judge.
// Composed from each owner's exported reads; no table is named here.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  hosOnTruck,
  IDLE_MESSAGE_CATEGORY,
  idleStopFacts,
  liveAirTempF,
  normalisePhone,
  ptoFromAuxInputs,
  yardFencesFromAddresses,
  type IdleTextFacts,
  type YardFence,
} from "@silvicom/shared";
import type { Env } from "../env.js";
import { listIdleIncidents, readHosSeats, readIdleLiveStats, readSamsaraAddresses, samsaraDeferralOf, type IdleIncident, type IdleLiveStats, type VehiclePositionRow } from "../modules/samsara/index.js";
import { readTruckLoadPlans } from "../modules/loads/index.js";
import { readDriverTextTimes, readIdleDrivers, readIdleTrucks, type IdleTruck, type OpenEpisodeRow } from "../modules/idle/index.js";
import { driverMessageOptOuts, driverNumberState } from "../modules/messaging/index.js";

/** Yards change when the office tags an address in Samsara; an hour is soon enough, and 600 addresses a minute is not. */
const YARD_TTL_MS = 60 * 60_000;
const yardCache = new Map<string, { at: number; fences: YardFence[] }>();

/** Test seam: forget the cached yards. */
export function __resetYardCache(): void {
  yardCache.clear();
}

/**
 * Our yards, read from Samsara at most hourly. A failed read keeps the last good list; with none, it
 * THROWS — a stop at our own yard would otherwise lose its excuse, and a missing fact must hold the
 * tick, never send (D-IT4).
 */
async function yardFences(admin: SupabaseClient, env: Env, orgId: string, nowMs: number): Promise<YardFence[]> {
  const cached = yardCache.get(orgId);
  if (cached && nowMs - cached.at < YARD_TTL_MS) return cached.fences;
  try {
    const fences = yardFencesFromAddresses(await readSamsaraAddresses(admin, env, orgId));
    yardCache.set(orgId, { at: nowMs, fences });
    return fences;
  } catch (e) {
    if (cached) return cached.fences;
    throw e;
  }
}

/** What the tick needs per episode beside the gate's facts: who, which incident, and the truck's unit. */
export interface EpisodeFacts {
  facts: IdleTextFacts;
  truck: IdleTruck | null;
  driverId: string | null;
  samsaraDriverId: string | null;
  incidentUrl: string | null;
  /**
   * D-ORC37: the driver opted out of `idling` messages — already folded into `facts.driver.consent` as `stopped`
   * (below), and kept apart here because the harm checker must say WHICH stop it was (ORC-P2b, D-ORC33).
   * False with no driver.
   */
  optedOut: boolean;
}

/** Samsara's idle incident for this stop: same truck, fired after the engine turned Idle (less a minute for clocks). */
function incidentFor(incidents: readonly IdleIncident[], samsaraVehicleId: string | null, idleSince: string): IdleIncident | null {
  if (!samsaraVehicleId) return null;
  const from = Date.parse(idleSince) - 60_000;
  const mine = incidents.filter((i) => i.vehicleSamsaraId === samsaraVehicleId && Date.parse(i.happenedAt) >= from);
  return mine.sort((a, b) => Date.parse(a.happenedAt) - Date.parse(b.happenedAt))[0] ?? null;
}

/**
 * The gate's facts for each episode, keyed by episode id. Every read is made once for the whole set.
 * A read that fails throws (the tick decides nothing this minute) — except Samsara's live stats, whose
 * absence the gate already holds on: no air temperature is `temperature_unknown`, no PTO reading
 * `pto_unknown`.
 */
export async function gatherIdleFacts(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  episodes: readonly { episode: OpenEpisodeRow; position: VehiclePositionRow; textsSent: IdleTextFacts["episode"]["textsSent"]; state: string | null }[],
  now: Date,
): Promise<Map<string, EpisodeFacts>> {
  const out = new Map<string, EpisodeFacts>();
  if (episodes.length === 0) return out;
  const trucks = await readIdleTrucks(admin, orgId, episodes.map((e) => e.episode.vehicle_id));
  const samsaraIds = [...trucks.values()].map((t) => t.samsaraVehicleId).filter((id): id is string => !!id);

  const [plans, seats, yards, incidents] = await Promise.all([
    readTruckLoadPlans(admin, orgId),
    readHosSeats(admin, orgId),
    yardFences(admin, env, orgId, now.getTime()),
    listIdleIncidents(admin, orgId, new Date(Math.min(...episodes.map((e) => Date.parse(e.episode.idle_since))) - 60_000).toISOString()),
  ]);
  let stats = new Map<string, IdleLiveStats>();
  try {
    stats = await readIdleLiveStats(admin, env, orgId, samsaraIds);
  } catch (e) {
    // ORC-P2b (D-ORC38, ORC-M4): inside the idling playbook's world read (`withSamsaraDeferral`), Samsara's "not
    // now" — a 429's Retry-After, the governor's empty bucket — is thrown, not waited out. It is not a missing
    // fact: swallowed here it would become this minute's `temperature_unknown` hold, and the run would never
    // learn to wait for the time Samsara named. So it goes on to the runner, which waits (`deferralOf`). Outside
    // that wrapper (IDLE-TEXTS' own minute) the governor waits and retries itself and never throws one.
    if (samsaraDeferralOf(e)) throw e;
    console.error(`[idle-texts] live stats failed for org ${orgId} — air and PTO unknown this minute:`, e instanceof Error ? e.message : e);
  }

  const hosByEpisode = new Map(episodes.map((e) => [e.episode.id, hosOnTruck(trucks.get(e.episode.vehicle_id)?.samsaraVehicleId ?? null, seats)]));
  const drivers = await readIdleDrivers(admin, orgId, [...new Set([...hosByEpisode.values()].map((h) => h?.samsaraDriverId).filter((id): id is string => !!id))]);
  const textTimes = await readDriverTextTimes(admin, orgId, [...drivers.values()].map((d) => d.id), new Date(now.getTime() - 24 * 3_600_000).toISOString());
  const consent = new Map<string, "agreed" | "stopped" | "none">();
  for (const d of drivers.values()) {
    const phone = normalisePhone(d.phone);
    if (phone && !consent.has(phone)) consent.set(phone, await driverNumberState(admin, orgId, phone));
  }
  // D-ORC37: a driver who opted out of `idling` messages (a STOP to an idle text, or the app's own control) is
  // judged `stopped`, so the gate holds `stopped` — final for the stop — in IDLE-TEXTS and in the playbook alike
  // (both read these facts), instead of planning a message the send would refuse. The number's own STOP above
  // stays the line's; this is the category's, read through messaging's one reader.
  const optOuts = await driverMessageOptOuts(admin, orgId, [...drivers.values()].map((d) => d.id));
  const optedOut = (driverId: string) => optOuts.get(driverId)?.has(IDLE_MESSAGE_CATEGORY) ?? false;

  for (const { episode, position, textsSent, state } of episodes) {
    const truck = trucks.get(episode.vehicle_id) ?? null;
    const hos = hosByEpisode.get(episode.id) ?? null;
    const driver = hos?.onThisTruck ? (drivers.get(hos.samsaraDriverId) ?? null) : null;
    const phone = normalisePhone(driver?.phone);
    const live = truck?.samsaraVehicleId ? stats.get(truck.samsaraVehicleId) : undefined;
    const incident = incidentFor(incidents, truck?.samsaraVehicleId ?? null, episode.idle_since);
    out.set(episode.id, {
      truck,
      driverId: driver?.id ?? null,
      samsaraDriverId: hos?.onThisTruck ? hos.samsaraDriverId : null,
      incidentUrl: incident?.url ?? episode.samsara_incident_url,
      optedOut: driver ? optedOut(driver.id) : false,
      facts: {
        now,
        episode: {
          idleSince: episode.idle_since,
          startedAt: { lat: episode.started_lat, lng: episode.started_lng },
          latest: { lat: position.lat, lng: position.lng, sampledAt: position.sampled_at, engineState: position.engine_state, speedMph: position.speed_mph },
          textsSent,
          state,
        },
        hos,
        incidentDriverId: incident?.driverSamsaraId ?? null,
        stops: idleStopFacts(plans.byVehicleId.get(episode.vehicle_id)),
        yards,
        airTempF: liveAirTempF(live?.ambient, now),
        hasApu: truck?.hasApu ?? null,
        ptoActive: live ? ptoFromAuxInputs(live.auxInputs) : null,
        driver: driver
          ? { phone, consent: optedOut(driver.id) ? "stopped" : phone ? (consent.get(phone) ?? "none") : "none", idleTextsToday: textTimes.get(driver.id) ?? [] }
          : null,
      },
    });
  }
  return out;
}

/** The gate's facts for an episode still under 20 minutes: the gate answers `counting` from the episode alone. */
export function countingFacts(l: { episode: OpenEpisodeRow; position: VehiclePositionRow; state: string | null }, textsSent: IdleTextFacts["episode"]["textsSent"], now: Date): IdleTextFacts {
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
export function watchFacts(f: IdleTextFacts): IdleTextFacts {
  if (!f.driver || f.driver.consent !== "none") return f;
  return { ...f, driver: { ...f.driver, consent: "agreed" } };
}
