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
// - **The driver's app.** `hasLiveApp` is lane M's `driverAppLive` (ORC-M4): the one rule `messaging.message_driver`
//   refuses on, so the playbook and the send cannot disagree about whose app is live.
// - **Idle texts' REAL sends count as sent here** (`idle_texts` rows with mode `sent`, never Watch's would-texts).
//   At a promotion the two paths swap trucks between two minutes; a stop idle texts already texted must not get
//   the same kind again from the playbook (D-ORC17 "no double texts", `idlingHandover.ts`). In Watch idle texts
//   sends nothing, so the parity week reads exactly what P1 read.
//
// ── VERSION 3 (ORC-P2b) ──────────────────────────────────────────────────────────────────────────
// - **Samsara's "not now".** The whole read runs inside lane M's `withSamsaraDeferral`, and `gatherIdleFacts`
//   rethrows a deferral instead of swallowing it, so a 429 or the governor's empty bucket reaches the runner as a
//   deferral (it waits for Samsara's time, spending nothing) and never as a missing fact.
// - **The rails' facts, read once per org with everything else:** the driver's `idling` opt-out (from
//   `gatherIdleFacts`), whether the truck is in the shop (lane C's `vehicleInShop`), and — for the SMS fallback —
//   the read state of the stop's app messages (lane M's `messageReadState`, by the message ids the playbook chose
//   itself, `idlingMessageId`). A message never posted is absent from that read, which is how Watch's would-sends
//   and SMS sends are told apart from app messages without a second record.
// - **One call line and one fallback per stop**, from the playbook's own record (`call`, `<kind>_sms` steps).
import type { SupabaseClient } from "@supabase/supabase-js";
import { IDLE_TEXT_FIRST_AT_MIN, IDLING_CALL_STEP, idlingFallbackStep, idlingPlaybook, stateFromFormattedLocation, type IdleTextFacts, type IdleTextKind, type IdlingAppMessage } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { vehicleInShop } from "../../../modules/followups/index.js";
import { readEpisodeTexts, readOpenEpisodes } from "../../../modules/idle/index.js";
import { driverAppLive, messageReadState } from "../../../modules/messaging/index.js";
import type { OpsActRecord, OpsStore } from "../../../modules/ops/index.js";
import { getCarrierIdentity } from "../../../modules/org/index.js";
import { readVehiclePositions, withSamsaraDeferral } from "../../../modules/samsara/index.js";
import { countingFacts, gatherIdleFacts } from "../../idleTextsFacts.js";
import { idlingMessageId } from "./runtime.js";

export interface IdlingEpisodeView {
  vehicleId: string;
  gate: IdleTextFacts;
  driverId: string | null;
  /** D-ORC18: the driver's app is live (`driverAppLive`). False with no driver. */
  hasLiveApp: boolean;
  unitNumber: string;
  idleMinutes: number;
  /** v3 (header): the case's subject, the rails' facts, and the stop's own record of fallbacks and its call line. */
  samsaraVehicleId: string | null;
  optedOut: boolean | null;
  inShop: boolean | null;
  appMessage: IdlingAppMessage | null;
  called: boolean;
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

/** A stop's own decisions by step key: messages (`first`…), SMS fallbacks (`first_sms`…) and its call line. */
export interface OwnStopRecord {
  runId: string;
  stepKey: string;
  at: string;
}

/**
 * The playbook's acts by stop and by driver, from its own steps. `byStop` holds the MESSAGES the gate spaces
 * (a kind once); `byDriver` every message the driver got, fallbacks included (each is a message to that driver,
 * as the runner's daily limit counts it); `steps` every decision of the stop, for the fallback and the call line.
 */
export function ownRecord(acts: readonly OpsActRecord[]): { byStop: Map<string, IdleTextFacts["episode"]["textsSent"]>; byDriver: Map<string, string[]>; steps: Map<string, OwnStopRecord[]> } {
  const byStop = new Map<string, IdleTextFacts["episode"]["textsSent"]>();
  const byDriver = new Map<string, string[]>();
  const steps = new Map<string, OwnStopRecord[]>();
  const fallbacks = KINDS.map((k) => idlingFallbackStep(k as IdleTextKind));
  for (const a of acts) {
    if (a.sourceId && (KINDS.includes(a.stepKey) || fallbacks.includes(a.stepKey) || a.stepKey === IDLING_CALL_STEP)) {
      steps.set(a.sourceId, [...(steps.get(a.sourceId) ?? []), { runId: a.runId, stepKey: a.stepKey, at: a.at }]);
    }
    if (KINDS.includes(a.stepKey) && a.sourceId) byStop.set(a.sourceId, [...(byStop.get(a.sourceId) ?? []), { kind: a.stepKey as IdleTextKind, at: a.at }]);
    if ((KINDS.includes(a.stepKey) || fallbacks.includes(a.stepKey)) && a.driverId) byDriver.set(a.driverId, [...(byDriver.get(a.driverId) ?? []), a.at]);
  }
  return { byStop, byDriver, steps };
}

/**
 * The stop's newest app message that has had no SMS fallback yet, with its read state; null when there is none.
 * A message is an app message exactly when it was posted (`messageReadState` knows it): a text and a Watch
 * would-send never are.
 */
export function newestAppMessage(steps: readonly OwnStopRecord[], read: ReadonlyMap<string, { postedAt: string; read: boolean }>): IdlingAppMessage | null {
  const done = new Set(steps.map((x) => x.stepKey));
  const posted = steps
    .filter((x) => KINDS.includes(x.stepKey) && !done.has(idlingFallbackStep(x.stepKey as IdleTextKind)))
    .flatMap((x) => {
      const r = read.get(idlingMessageId(x.runId, x.stepKey));
      return r ? [{ kind: x.stepKey as IdleTextKind, postedAt: r.postedAt, read: r.read }] : [];
    })
    .sort((a, b) => Date.parse(b.postedAt) - Date.parse(a.postedAt));
  return posted[0] ?? null;
}

/** A stop's texts so far: the playbook's own acts, and idle texts' REAL sends of a kind the playbook has not (header). */
export function mergeSent(own: IdleTextFacts["episode"]["textsSent"], idleTexts: readonly { kind: IdleTextKind; at: string; mode: string }[]): IdleTextFacts["episode"]["textsSent"] {
  const sent = idleTexts.filter((t) => t.mode === "sent" && !own.some((o) => o.kind === t.kind)).map(({ kind, at }) => ({ kind, at }));
  return [...own, ...sent];
}

/** The Supabase-backed reader, memoised per org for WORLD_TTL_MS (see the header). */
export function idlingWorldReader(admin: SupabaseClient, env: Env, store: OpsStore): ReadIdlingWorld {
  const memo = new Map<string, { at: number; world: Promise<IdlingWorld> }>();
  return (orgId, now) => {
    const hit = memo.get(orgId);
    if (hit && now.getTime() - hit.at < WORLD_TTL_MS) return hit.world;
    // Inside lane M's wrapper, a Samsara 429 or an empty bucket is thrown as a deferral, never waited out (header).
    const world = withSamsaraDeferral(() => readIdlingWorld(admin, env, store, orgId, now));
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
  const drivers = [...facts.values()].map((f) => f.driverId).filter((id): id is string => !!id);
  const dueSteps = due.flatMap((l) => own.steps.get(l.episode.id) ?? []);
  const [apps, shop, read] = await Promise.all([
    drivers.length ? driverAppLive(admin, orgId, drivers, now) : Promise.resolve(new Map<string, boolean>()),
    due.length ? vehicleInShop(admin, orgId, due.map((l) => l.episode.vehicle_id), now) : Promise.resolve(new Map()),
    dueSteps.length ? messageReadState(admin, orgId, dueSteps.filter((x) => KINDS.includes(x.stepKey)).map((x) => idlingMessageId(x.runId, x.stepKey))) : Promise.resolve(new Map()),
  ]);

  const out = new Map<string, IdlingEpisodeView>();
  for (const l of live) {
    const f = facts.get(l.episode.id);
    // IDLE-TEXTS' choice of facts (idleTexts.ts `judgeIdleStops`): gathered once due, the episode alone before —
    // with the REAL consent (header).
    const judged = f ? f.facts : countingFacts(l, sent(l.episode.id), now);
    // `gatherIdleFacts` filled the driver's day from `idle_texts`; the playbook's own record replaces it (header).
    const gate = judged.driver && f?.driverId ? { ...judged, driver: { ...judged.driver, idleTextsToday: own.byDriver.get(f.driverId) ?? [] } } : judged;
    const driverId = f?.driverId ?? null;
    const steps = own.steps.get(l.episode.id) ?? [];
    out.set(l.episode.id, {
      vehicleId: l.episode.vehicle_id,
      gate,
      driverId,
      hasLiveApp: driverId !== null && apps.get(driverId) === true,
      unitNumber: f?.truck?.unitNumber ?? "",
      idleMinutes: minutes(l.episode.idle_since),
      samsaraVehicleId: f?.truck?.samsaraVehicleId ?? null,
      optedOut: f && driverId ? f.optedOut : null,
      inShop: f ? shop.has(l.episode.vehicle_id) : null,
      appMessage: f ? newestAppMessage(steps, read) : null,
      called: steps.some((x) => x.stepKey === IDLING_CALL_STEP),
    });
  }
  return { carrier: c && "name" in c ? c.name : "", episodes: out, sampledAt: new Map(rows.map((p) => [p.vehicle_id, p.sampled_at])) };
}
