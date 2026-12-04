// The idling playbook's facts (ORC-P1): the same reads IDLE-TEXTS' minute makes, in the same order, through the
// same owners' exported interfaces (`gatherIdleFacts`, `countingFacts`, `watchFacts`), so the gate is handed
// what IDLE-TEXTS hands it. No table is named here (orchestration/, P1.8).
//
// ── ONE READ PER ORG PER TICK, NOT ONE PER RUN ──────────────────────────────────────────────────────
// The runner asks for one run's facts at a time, but `gatherIdleFacts` reads load plans, HOS seats, yards,
// Samsara incidents and one Samsara live-stats call for a whole set of trucks at once. Read per run, 20 idling
// trucks would be 20 Samsara calls a minute where IDLE-TEXTS makes one. So the world is read once per org and
// kept WORLD_TTL_MS — less than the runner's 30-second tick, so each tick reads afresh. Facts are dated by their
// SAMPLE time (D-ORC6), so a world a few seconds old is judged exactly as one read this instant.
//
// ── ITS OWN RECORD OF WHAT IT DID ───────────────────────────────────────────────────────────────────
// A stop's texts so far (`textsSent`) and the driver's texts today (`idleTextsToday`) space the next text. They
// are read from the playbook's own `would_act`/`acted` steps (`recentActs`, ORC-K3b), never from IDLE-TEXTS'
// `idle_texts`: IDLE-TEXTS records its would-text in the same minute, and whichever tick ran first would show
// the other a text as "already sent" the moment before it would have decided to send it.
import type { SupabaseClient } from "@supabase/supabase-js";
import { IDLE_TEXT_FIRST_AT_MIN, idlingPlaybook, stateFromFormattedLocation, type IdleTextFacts, type IdleTextKind } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { readIdleTextMode, readOpenEpisodes, type IdleTextMode } from "../../../modules/idle/index.js";
import type { OpsActRecord, OpsStore } from "../../../modules/ops/index.js";
import { getCarrierIdentity } from "../../../modules/org/index.js";
import { readVehiclePositions } from "../../../modules/samsara/index.js";
import { countingFacts, gatherIdleFacts, watchFacts } from "../../idleTextsFacts.js";
import { readIdleTextsHandover } from "../../idleTextsHandover.js";

export interface IdlingEpisodeView {
  vehicleId: string;
  gate: IdleTextFacts;
  driverId: string | null;
  unitNumber: string;
  idleMinutes: number;
  /** Samsara's place name for the truck's position: the worker's `{place}` slot (ORC-I1). */
  place: string | null;
}

export interface IdlingWorld {
  /**
   * IDLE-TEXTS' switch: Watch judges consent as agreed (`watchFacts`), On judges it as it is. Handed over (D-ORC45)
   * reads as On: the worker may act, so it judges consent as it is whatever IDLE-TEXTS' retired switch says.
   */
  mode: IdleTextMode;
  carrier: string;
  /** Open episodes that have a live position, by episode id. */
  episodes: Map<string, IdlingEpisodeView>;
  /** Newest sample time per vehicle, for a run whose episode closed (is the truck still reporting?). */
  sampledAt: Map<string, string>;
}

export type ReadIdlingWorld = (orgId: string, now: Date) => Promise<IdlingWorld>;

export const WORLD_TTL_MS = 20_000;
/** As IDLE-TEXTS' `readDriverTextTimes`: a driver's texts of the last 24 hours. */
const OWN_RECORD_MS = 24 * 3_600_000;
const KINDS: readonly string[] = ["first", "second", "evening"] satisfies IdleTextKind[];

/**
 * The worker's message of one kind is recorded as `w_notify_driver_<kind>` (`idlingWorkerKind`, harness
 * `workerStepKey`): the turn wakes only when the rule says that kind is due, and the model's message stands in for it.
 */
export const IDLING_WORKER_STEP_PREFIX = "w_notify_driver_";

/** The kind a step key records: the code rule's `first`, or the worker's `w_notify_driver_first`; else null. */
export function idlingStepKind(stepKey: string): IdleTextKind | null {
  const k = stepKey.startsWith(IDLING_WORKER_STEP_PREFIX) ? stepKey.slice(IDLING_WORKER_STEP_PREFIX.length) : stepKey;
  return KINDS.includes(k) ? (k as IdleTextKind) : null;
}

/** The playbook's acts by stop and by driver, from its own steps — the code rule's and the worker's alike. */
export function ownRecord(acts: readonly OpsActRecord[]): { byStop: Map<string, IdleTextFacts["episode"]["textsSent"]>; byDriver: Map<string, string[]> } {
  const byStop = new Map<string, IdleTextFacts["episode"]["textsSent"]>();
  const byDriver = new Map<string, string[]>();
  for (const a of acts) {
    const kind = idlingStepKind(a.stepKey);
    if (!kind) continue;
    if (a.sourceId) byStop.set(a.sourceId, [...(byStop.get(a.sourceId) ?? []), { kind, at: a.at }]);
    if (a.driverId) byDriver.set(a.driverId, [...(byDriver.get(a.driverId) ?? []), a.at]);
  }
  return { byStop, byDriver };
}

/** The Supabase-backed reader, memoised per org for WORLD_TTL_MS (see the header). */
export function idlingWorldReader(admin: SupabaseClient, env: Env, store: OpsStore): ReadIdlingWorld {
  const memo = new Map<string, { at: number; world: Promise<IdlingWorld> }>();
  return (orgId, now) => {
    const hit = memo.get(orgId);
    if (hit && now.getTime() - hit.at < WORLD_TTL_MS) return hit.world;
    const world = readIdlingWorld(admin, env, store, orgId, now);
    memo.set(orgId, { at: now.getTime(), world });
    // A failed read is not kept: the next run asks again rather than failing for 20 seconds on one error.
    world.catch(() => memo.delete(orgId));
    return world;
  };
}

async function readIdlingWorld(admin: SupabaseClient, env: Env, store: OpsStore, orgId: string, now: Date): Promise<IdlingWorld> {
  const [textsMode, handover, episodes, { rows }, acts] = await Promise.all([
    readIdleTextMode(admin, orgId),
    readIdleTextsHandover(store, orgId, now),
    readOpenEpisodes(admin, orgId),
    readVehiclePositions(admin, orgId),
    store.recentActs(orgId, idlingPlaybook.key, ["would_act", "acted"], new Date(now.getTime() - OWN_RECORD_MS).toISOString()),
  ]);
  const mode: IdleTextMode = handover.handedOver ? "on" : textsMode;
  const own = ownRecord(acts);
  const positions = new Map(rows.map((p) => [p.vehicle_id, p]));
  const live = episodes.flatMap((episode) => {
    const position = positions.get(episode.vehicle_id);
    return position ? [{ episode, position, state: stateFromFormattedLocation(position.formatted_location) }] : [];
  });
  const sent = (id: string) => own.byStop.get(id) ?? [];
  const minutes = (idleSince: string) => (now.getTime() - Date.parse(idleSince)) / 60_000;
  const due = live.filter((l) => minutes(l.episode.idle_since) >= IDLE_TEXT_FIRST_AT_MIN);
  const facts = await gatherIdleFacts(admin, env, orgId, due.map((l) => ({ ...l, textsSent: sent(l.episode.id) })), now);
  const c = due.length > 0 ? await getCarrierIdentity(admin, orgId) : null;

  const out = new Map<string, IdlingEpisodeView>();
  for (const l of live) {
    const f = facts.get(l.episode.id);
    // Exactly IDLE-TEXTS' choice (idleTexts.ts `runIdleTexts`): gathered facts once due, the episode alone before.
    const judged = f ? (mode === "on" ? f.facts : watchFacts(f.facts)) : countingFacts(l, sent(l.episode.id), now);
    // `gatherIdleFacts` filled the driver's day from `idle_texts`; the playbook's own record replaces it (header).
    const gate = judged.driver && f?.driverId ? { ...judged, driver: { ...judged.driver, idleTextsToday: own.byDriver.get(f.driverId) ?? [] } } : judged;
    out.set(l.episode.id, { vehicleId: l.episode.vehicle_id, gate, driverId: f?.driverId ?? null, unitNumber: f?.truck?.unitNumber ?? "", idleMinutes: minutes(l.episode.idle_since), place: l.position.formatted_location ?? null });
  }
  return { mode, carrier: c && "name" in c ? c.name : "", episodes: out, sampledAt: new Map(rows.map((p) => [p.vehicle_id, p.sampled_at])) };
}
