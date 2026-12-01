import type { DispatchBoardStop } from "./dispatchBoardContract.js";
import { normalizeHosStatus } from "./hos.js";
import { metersBetween } from "./idleEngine/timeline.js";
import { isRolling, POSITION_FRESH_MS, SAME_PLACE_METERS, type DutyStatus, type IdleTextDecision, type IdleTextFacts, type LoadStopFact, type YardFence } from "./idleTexts.js";

/**
 * Idle texts IT3 — the detector's pure half (docs/plans/maintenance/IDLE-TEXTS-PLAN.md D-IT1–D-IT3).
 * The minute tick (`apps/api/src/orchestration/idleTexts.ts`) does the reading and writing; everything
 * that DECIDES something about what it read is here, where it is tested without a database:
 *
 *   · `episodeStep` — does this truck's newest position open, continue, or end an episode (D-IT1).
 *   · `episodeDecision` — the episode row's `decision` / `hold_reason` from the gate's answer (D-IT3).
 *   · `idleStopFacts`, `yardFencesFromAddresses`, `hosOnTruck`, `liveAirTempF`, `ptoFromAuxInputs` —
 *     the raw facts turned into the gate's `IdleTextFacts` (D-IT4), each with its own fail-closed rule.
 *
 * Pure: the clock is an argument, no I/O.
 */

/**
 * An episode is RECORDED from 15 minutes of idle — Samsara's own alert threshold (§1) — though the first
 * text waits until 20 (Q-IT7). The rows between 15 and 20 are what the Watch week counts to judge whether
 * Samsara's app message alone ends the stop (Q-IT7's ruling: "Watch week counts stops that end 15–20").
 */
export const IDLE_EPISODE_OPEN_MIN = 15;
/** A truck silent this long has no live facts left: its episode ends `stale` rather than staying open forever. */
export const IDLE_EPISODE_STALE_MIN = 30;
/** Samsara's ambient air reading older than this is not today's weather at the truck (measured 2026-12-01: 23 of 25 idling trucks 0–2 min old, the other two 15 h and 75 days). */
export const AIR_TEMP_FRESH_MS = 30 * 60_000;

export type IdleEpisodeEndReason = "engine_off" | "engine_on" | "moved" | "stale";

/** One truck's newest live sample (`vehicle_positions`, 0341/0394). */
export interface IdlePosition {
  lat: number;
  lng: number;
  speedMph: number | null;
  sampledAt: string;
  engineState: "On" | "Idle" | "Off" | null;
  /** When the ECU's state turned what it is (`engine_state_at`). The episode's identity. */
  engineStateAt: string | null;
}

export interface OpenIdleEpisode {
  idleSince: string;
  startedLat: number;
  startedLng: number;
  /**
   * The detector's last minute that saw the truck idling on a LIVE sample (`last_checked_at`: a blip's
   * minute and a stale sample's minute do not advance it). Bounds a blip no minute saw (Q-IT10).
   */
  lastCheckedAt?: string | null;
  /** When a blip seen at a minute began, by Samsara's own `engineStateAt` — kept by the tick between minutes. */
  blipOnSince?: string | null;
}

/**
 * Q-IT10 (owner, 2026-12-01: "as recommended"): an engine "On" shorter than this, with the truck still
 * where the stop began, does not end the stop. Samsara reads a parked truck's revving or a few feet's
 * creep as On; measured over the fleet's last 24 h (175 trucks, 2026-12-01), 94 of 277 stops were one
 * stop split by such blips (259 of them, median 2.5 min, 90th percentile 4.3 min), and 32 of those
 * never reached 20 minutes in any one piece, so their drivers would never have been texted.
 *
 * Measured at the detector's minute (D-IT2): a blip seen at a tick is timed from Samsara's own
 * `engineStateAt`; one that began and ended between two ticks, from the last tick that saw Idle.
 */
export const IDLE_BLIP_MAX_MIN = 5;

export type IdleEpisodeStep =
  | { kind: "none" }
  | { kind: "open" }
  | { kind: "continue" }
  /** A short On inside the stop (Q-IT10): the stop stays open, and this minute is neither judged nor recorded. */
  | { kind: "pause" }
  /** `thenOpen`: the same position already qualifies as a NEW episode (the state turned Idle again). */
  | { kind: "end"; reason: IdleEpisodeEndReason; thenOpen: boolean };

const sameInstant = (a: string | null, b: string | null) => a !== null && b !== null && Date.parse(a) === Date.parse(b);

/**
 * Idle long enough, standing still, by the ECU's own clock — what opens an episode — and said by a LIVE
 * sample. A truck whose gateway went quiet keeps its last row in `vehicle_positions` forever, "Idle since"
 * whenever it fell silent: production's first minute (2026-12-01) opened trucks 563 (silent since
 * 2026-09-17, so "idling 107,830 min"), 723 (since the evening before) and 742, and ended all three
 * `stale` a minute later. The newest sample must be as fresh as the gate itself requires.
 */
export function qualifiesAsIdle(pos: IdlePosition | null, now: Date): boolean {
  if (!pos || pos.engineState !== "Idle" || !pos.engineStateAt) return false;
  if (isRolling(pos.speedMph)) return false;
  if (now.getTime() - Date.parse(pos.sampledAt) > POSITION_FRESH_MS) return false;
  return now.getTime() - Date.parse(pos.engineStateAt) >= IDLE_EPISODE_OPEN_MIN * 60_000;
}

/**
 * An ended stop the same idle instant may take up again: the ECU says the engine never left Idle since
 * `idleSince`, and the truck still stands where the stop began. That is the same stop, ended by a gap in
 * the data (`stale`) — not a new one, and not one to lose: the episode key is the instant, so a new row
 * for it cannot exist. Away from the start it stays ended, or it would end "moved" again every minute.
 */
export function resumesEndedEpisode(ended: OpenIdleEpisode, pos: IdlePosition, now: Date): boolean {
  return qualifiesAsIdle(pos, now) && sameInstant(pos.engineStateAt, ended.idleSince) && metersBetween({ lat: ended.startedLat, lng: ended.startedLng }, pos) <= SAME_PLACE_METERS;
}

/**
 * What the newest position does to the truck's open episode, if any (D-IT1).
 *
 * The episode is keyed by the instant the state turned Idle, so looking every minute writes one row per
 * stop. It ends when the state leaves Idle (or turns Idle anew — a new instant is a new stop), when the
 * truck moves more than `SAME_PLACE_METERS`, or when the truck has said nothing for
 * `IDLE_EPISODE_STALE_MIN`. A short gap in the data keeps it open: the gate holds it as stale meanwhile.
 */
export function episodeStep(open: OpenIdleEpisode | null, pos: IdlePosition | null, now: Date): IdleEpisodeStep {
  const qualifies = qualifiesAsIdle(pos, now);
  if (!open) return qualifies ? { kind: "open" } : { kind: "none" };
  if (!pos || now.getTime() - Date.parse(pos.sampledAt) > IDLE_EPISODE_STALE_MIN * 60_000) return { kind: "end", reason: "stale", thenOpen: false };
  if (pos.engineState === "Off") return { kind: "end", reason: "engine_off", thenOpen: false };
  if (pos.engineState !== "Idle" && pos.engineState !== "On") return { kind: "end", reason: "stale", thenOpen: false };
  if (isRolling(pos.speedMph) || metersBetween({ lat: open.startedLat, lng: open.startedLng }, pos) > SAME_PLACE_METERS) {
    return { kind: "end", reason: "moved", thenOpen: false };
  }
  const blipMs = IDLE_BLIP_MAX_MIN * 60_000;
  if (pos.engineState === "On") {
    // A blip in progress, timed by Samsara: shorter than the limit keeps the stop; longer ends it.
    const onSince = pos.engineStateAt ? Date.parse(pos.engineStateAt) : NaN;
    return Number.isFinite(onSince) && now.getTime() - onSince < blipMs ? { kind: "pause" } : { kind: "end", reason: "engine_on", thenOpen: false };
  }
  if (sameInstant(pos.engineStateAt, open.idleSince)) return { kind: "continue" };
  // Idle from a new instant: the engine left Idle and came back. The same stop when the On was shorter than
  // the limit — timed exactly when a minute saw it (Samsara's On instant to its Idle instant); else bounded
  // from the last minute that saw Idle on a live sample, whose sample was at most POSITION_FRESH_MS older,
  // so the bound is shortened by that much and never joins an On that could have reached the limit.
  const back = pos.engineStateAt ? Date.parse(pos.engineStateAt) : NaN;
  const onSince = open.blipOnSince ? Date.parse(open.blipOnSince) : NaN;
  const lastIdle = open.lastCheckedAt ? Date.parse(open.lastCheckedAt) : NaN;
  if (Number.isFinite(back) && Number.isFinite(onSince)) {
    if (back - onSince < blipMs) return { kind: "continue" };
  } else if (Number.isFinite(back) && Number.isFinite(lastIdle) && back - lastIdle < blipMs - POSITION_FRESH_MS) {
    return { kind: "continue" };
  }
  return { kind: "end", reason: "engine_on", thenOpen: qualifies };
}

/** The truck as Samsara says it is at the moment of sending (D-IT5), read live, not from the stored row. */
export interface VehicleNowFact {
  engineState: "On" | "Idle" | "Off" | null;
  lat: number | null;
  lng: number | null;
  speedMph: number | null;
  /** When the GPS fix was taken. */
  at: string | null;
}

/**
 * D-IT5: re-checked seconds before a text goes. Sent only when Samsara says, now, that the engine idles,
 * the truck stands where the stop began and the fix is live — any doubt is "stopped before the text",
 * never a text to a driver who has just turned the engine off.
 */
export function stillIdlingAtSend(startedAt: { lat: number; lng: number }, live: VehicleNowFact | null, now: Date): boolean {
  if (!live || live.engineState !== "Idle" || live.lat === null || live.lng === null || !live.at) return false;
  if (now.getTime() - Date.parse(live.at) > POSITION_FRESH_MS) return false;
  if (isRolling(live.speedMph)) return false;
  return metersBetween(startedAt, { lat: live.lat, lng: live.lng }) <= SAME_PLACE_METERS;
}

export type IdleEpisodeDecision = "watching" | "would_text" | "texted" | "held";

/**
 * The episode row's latest decision (D-IT3). Once a text is decided for the stop the row says so for the
 * rest of it — "Would text" / "Texted" is what the tab must show — while `hold_reason` keeps saying why
 * nothing MORE goes now. Before 20 minutes it is `watching`.
 */
export function episodeDecision(
  answer: IdleTextDecision,
  textsDecided: number,
  mode: "watch" | "on",
): { decision: IdleEpisodeDecision; holdReason: string | null } {
  const textedWord: IdleEpisodeDecision = mode === "on" ? "texted" : "would_text";
  if ("send" in answer) return { decision: textedWord, holdReason: null };
  if (textsDecided > 0) return { decision: textedWord, holdReason: answer.hold };
  return { decision: answer.hold === "counting" ? "watching" : "held", holdReason: answer.hold };
}

/**
 * The stops that can excuse a truck (D-IT4 check 3): the current load's stops it has not left, and the
 * next load's first stop. A stop McLeod marks departed is not one the truck is waiting at, so it is not
 * here; `arrivedNotDeparted` is "arrived, not yet behind the truck", which is what `currentAhead` holds.
 * Read from the dispatch board's own plan (`readTruckLoadPlans`, D-IT6) — never a second stop query.
 */
export function idleStopFacts(
  plan: { currentAhead: readonly DispatchBoardStop[]; next: { nextStop: DispatchBoardStop | null } | null } | undefined,
): LoadStopFact[] {
  if (!plan) return [];
  const stops = [...plan.currentAhead, ...(plan.next?.nextStop ? [plan.next.nextStop] : [])];
  return stops.map((s) => ({
    lat: s.lat,
    lng: s.lng,
    arrivedOrDueAt: s.arrivedAt ?? s.appointmentStart,
    leftOrEndsAt: s.appointmentEnd ?? s.appointmentStart,
    arrivedNotDeparted: s.arrivedAt !== null,
  }));
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Our yards (Q-IT3): Samsara addresses tagged `yard`, each with its own geofence. The tag lives in
 * Samsara (two on 2026-12-01: 1301 Armitage Ave, Melrose Park, and Elgin Yard, 70 Airport Rd — both
 * polygons), so a yard the office tags there is excused here on the next read, with no code change.
 * An address with no usable geofence is skipped: it cannot be measured against.
 */
export function yardFencesFromAddresses(addresses: readonly unknown[]): YardFence[] {
  const out: YardFence[] = [];
  for (const raw of addresses) {
    const a = obj(raw);
    const types = Array.isArray(a?.addressTypes) ? a.addressTypes : [];
    if (!types.includes("yard")) continue;
    const g = obj(a?.geofence);
    const c = obj(g?.circle);
    const lat = num(c?.latitude);
    const lng = num(c?.longitude);
    const r = num(c?.radiusMeters);
    if (lat !== null && lng !== null && r !== null && r > 0) {
      out.push({ kind: "circle", center: { lat, lng }, radiusMeters: r });
      continue;
    }
    const vertices = Array.isArray(obj(g?.polygon)?.vertices) ? (obj(g?.polygon)!.vertices as unknown[]) : [];
    const points = vertices
      .map((v) => ({ lat: num(obj(v)?.latitude), lng: num(obj(v)?.longitude) }))
      .filter((p): p is { lat: number; lng: number } => p.lat !== null && p.lng !== null);
    if (points.length >= 3) out.push({ kind: "polygon", points });
  }
  return out;
}

/** One driver's HOS row as `driver_hos_clocks` holds it (0450). */
export interface HosSeat {
  samsaraDriverId: string;
  samsaraVehicleId: string | null;
  dutyStatus: string;
  fetchedAt: string;
}

/**
 * Who Samsara says is logged into this truck (D-IT4 check 8), from the HOS clocks it reads every five
 * minutes. No HOS rows at all is "unknown" (null). Rows but none on this truck is "no driver", stamped
 * with the read's own time so the gate judges ITS freshness. A status Samsara sends that we do not know
 * is unknown, never guessed.
 */
export function hosOnTruck(samsaraVehicleId: string | null, seats: readonly HosSeat[]): IdleTextFacts["hos"] {
  if (seats.length === 0 || !samsaraVehicleId) return null;
  const newest = seats.reduce((m, s) => (s.fetchedAt > m ? s.fetchedAt : m), seats[0]!.fetchedAt);
  const here = seats.filter((s) => s.samsaraVehicleId === samsaraVehicleId);
  if (here.length === 0) return { dutyStatus: "off_duty", fetchedAt: newest, samsaraDriverId: "", onThisTruck: false };
  // The one driving or on duty first: in a team, that is the one who can answer — but the gate holds a
  // team anyway (`othersOnTruck`), so the order only decides which name the tab shows.
  const order = ["driving", "on_duty", "yard_move", "personal_conveyance", "off_duty", "sleeper", "unknown"];
  const ranked = here
    .map((s) => ({ s, status: normalizeHosStatus(s.dutyStatus) }))
    .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
  const first = ranked[0]!;
  if (first.status === "unknown") return null;
  return {
    dutyStatus: first.status as DutyStatus,
    fetchedAt: first.s.fetchedAt,
    samsaraDriverId: first.s.samsaraDriverId,
    onThisTruck: true,
    othersOnTruck: here.length - 1,
  };
}

/** Samsara's ambient air reading in °F, or null when it is missing or not fresh (the gate then holds). */
export function liveAirTempF(reading: { value: number; time: string } | null | undefined, now: Date): number | null {
  if (!reading || !Number.isFinite(reading.value)) return null;
  if (now.getTime() - Date.parse(reading.time) > AIR_TEMP_FRESH_MS) return null;
  return Math.round(((reading.value / 1000) * 9) / 5 + 32);
}

/**
 * Is PTO running (D-IT4 check 6), from Samsara's auxiliary inputs.
 *
 * ── A TRUCK WITH NO PTO INPUT HAS PTO OFF, AND THAT IS SAMSARA'S OWN READING, NOT A GUESS ───────────
 * PTO reaches Samsara only through an auxiliary input wired to it. Measured 2026-12-01: none of 254
 * trucks reports any auxiliary input, and Samsara's own idle report says `ptoState: "inactive"` for every
 * one of its 200 idle events of the day before — the idle engine's `pto_active` is false from the same
 * source. So "no PTO input" is answered exactly as Samsara answers it (false), not held as unknown: holding
 * it would hold every stop of the fleet, which is not failing closed but not running at all. A truck
 * that IS wired reports the input by name, and its value decides.
 */
export function ptoFromAuxInputs(inputs: readonly { name: string | null; value: boolean | null }[]): boolean | null {
  const pto = inputs.filter((i) => /\bpto\b|power\s*take/i.test(i.name ?? ""));
  if (pto.length === 0) return false;
  if (pto.some((i) => i.value === true)) return true;
  return pto.every((i) => i.value === false) ? false : null;
}
