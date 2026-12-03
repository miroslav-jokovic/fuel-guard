// The idling playbook's facts (ORC-P1): the same reads IDLE-TEXTS' minute makes, in the same order, through the
// same owners' exported interfaces (`gatherIdleFacts`, `countingFacts`), so the gate is handed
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
//
// ── VERSION 2 (ORC-P2) ──────────────────────────────────────────────────────────────────────────
// - **Real consent.** The gate's facts are `gatherIdleFacts`' own, never `watchFacts`: the channel choice asks
//   whether a number really agreed (idling.ts header, "Real consent, in every mode").
// - **The driver's app.** `hasLiveApp` is messaging's own read (`loginForDriver`, `lastAppCheckIns`) against
//   DRIVER_APP_LIVE_DAYS, the rule `messaging.message_driver` refuses on.
// - **Idle texts' REAL sends count as sent here** (`idle_texts` rows with mode `sent`, never Watch's would-texts).
//   At a promotion the two paths swap trucks between two minutes; a stop idle texts already texted must not get
//   the same kind again from the playbook (D-ORC17 "no double texts", `idlingHandover.ts`). In Watch idle texts
//   sends nothing, so the parity week reads exactly what P1 read.
import type { SupabaseClient } from "@supabase/supabase-js";
import { DRIVER_APP_LIVE_DAYS, IDLE_TEXT_FIRST_AT_MIN, idlingPlaybook, stateFromFormattedLocation, type IdleTextFacts, type IdleTextKind } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { readEpisodeTexts, readOpenEpisodes } from "../../../modules/idle/index.js";
import { lastAppCheckIns, loginForDriver } from "../../../modules/messaging/index.js";
import type { OpsActRecord, OpsStore } from "../../../modules/ops/index.js";
import { getCarrierIdentity } from "../../../modules/org/index.js";
import { readVehiclePositions } from "../../../modules/samsara/index.js";
import { countingFacts, gatherIdleFacts } from "../../idleTextsFacts.js";

export interface IdlingEpisodeView {
  vehicleId: string;
  gate: IdleTextFacts;
  driverId: string | null;
  /** D-ORC18: the driver's app checked in within DRIVER_APP_LIVE_DAYS. False with no driver. */
  hasLiveApp: boolean;
  unitNumber: string;
  idleMinutes: number;
}

export interface IdlingWorld {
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

/** The playbook's acts by stop and by driver, from its own steps. */
export function ownRecord(acts: readonly OpsActRecord[]): { byStop: Map<string, IdleTextFacts["episode"]["textsSent"]>; byDriver: Map<string, string[]> } {
  const byStop = new Map<string, IdleTextFacts["episode"]["textsSent"]>();
  const byDriver = new Map<string, string[]>();
  for (const a of acts) {
    if (!KINDS.includes(a.stepKey)) continue;
    if (a.sourceId) byStop.set(a.sourceId, [...(byStop.get(a.sourceId) ?? []), { kind: a.stepKey as IdleTextKind, at: a.at }]);
    if (a.driverId) byDriver.set(a.driverId, [...(byDriver.get(a.driverId) ?? []), a.at]);
  }
  return { byStop, byDriver };
}

/** A stop's texts so far: the playbook's own acts, and idle texts' REAL sends of a kind the playbook has not (header). */
export function mergeSent(own: IdleTextFacts["episode"]["textsSent"], idleTexts: readonly { kind: IdleTextKind; at: string; mode: string }[]): IdleTextFacts["episode"]["textsSent"] {
  const sent = idleTexts.filter((t) => t.mode === "sent" && !own.some((o) => o.kind === t.kind)).map(({ kind, at }) => ({ kind, at }));
  return [...own, ...sent];
}

/** Which drivers' apps are live now: messaging's login and check-in reads, one each for the whole set. */
async function liveApps(admin: SupabaseClient, orgId: string, driverIds: readonly string[], now: Date): Promise<Set<string>> {
  const logins = new Map<string, string>();
  for (const id of new Set(driverIds)) {
    const user = await loginForDriver(admin, orgId, id);
    if (user) logins.set(id, user);
  }
  if (logins.size === 0) return new Set();
  const seen = await lastAppCheckIns(admin, orgId, [...logins.values()]);
  const live = new Set<string>();
  for (const [driverId, user] of logins) {
    const at = seen.get(user);
    if (at && now.getTime() - Date.parse(at) <= DRIVER_APP_LIVE_DAYS * 86_400_000) live.add(driverId);
  }
  return live;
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
  const [episodes, { rows }, acts] = await Promise.all([
    readOpenEpisodes(admin, orgId),
    readVehiclePositions(admin, orgId),
    store.recentActs(orgId, idlingPlaybook.key, ["would_act", "acted"], new Date(now.getTime() - OWN_RECORD_MS).toISOString()),
  ]);
  const own = ownRecord(acts);
  const positions = new Map(rows.map((p) => [p.vehicle_id, p]));
  const live = episodes.flatMap((episode) => {
    const position = positions.get(episode.vehicle_id);
    return position ? [{ episode, position, state: stateFromFormattedLocation(position.formatted_location) }] : [];
  });
  const minutes = (idleSince: string) => (now.getTime() - Date.parse(idleSince)) / 60_000;
  const due = live.filter((l) => minutes(l.episode.idle_since) >= IDLE_TEXT_FIRST_AT_MIN);
  const theirs = await readEpisodeTexts(admin, orgId, due.map((l) => l.episode.id));
  const sent = (id: string) => mergeSent(own.byStop.get(id) ?? [], theirs.get(id) ?? []);
  const facts = await gatherIdleFacts(admin, env, orgId, due.map((l) => ({ ...l, textsSent: sent(l.episode.id) })), now);
  const c = due.length > 0 ? await getCarrierIdentity(admin, orgId) : null;
  const apps = await liveApps(admin, orgId, [...facts.values()].map((f) => f.driverId).filter((id): id is string => !!id), now);

  const out = new Map<string, IdlingEpisodeView>();
  for (const l of live) {
    const f = facts.get(l.episode.id);
    // IDLE-TEXTS' choice of facts (idleTexts.ts `runIdleTexts`): gathered once due, the episode alone before —
    // with the REAL consent (header).
    const judged = f ? f.facts : countingFacts(l, sent(l.episode.id), now);
    // `gatherIdleFacts` filled the driver's day from `idle_texts`; the playbook's own record replaces it (header).
    const gate = judged.driver && f?.driverId ? { ...judged, driver: { ...judged.driver, idleTextsToday: own.byDriver.get(f.driverId) ?? [] } } : judged;
    const driverId = f?.driverId ?? null;
    out.set(l.episode.id, { vehicleId: l.episode.vehicle_id, gate, driverId, hasLiveApp: driverId !== null && apps.has(driverId), unitNumber: f?.truck?.unitNumber ?? "", idleMinutes: minutes(l.episode.idle_since) });
  }
  return { carrier: c && "name" in c ? c.name : "", episodes: out, sampledAt: new Map(rows.map((p) => [p.vehicle_id, p.sampled_at])) };
}
