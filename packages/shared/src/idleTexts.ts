import { metersBetween } from "./idleEngine/timeline.js";
import { driverMessageTemplateKey, type DriverMessageCategory } from "./driverMessagingContract.js";
import { classifyIdleEvent } from "./idleScoring.js";
import { STOPPED_SPEED_MPH } from "./livemap.js";
import type { LatLng } from "./smartFueling/flexPolyline.js";
import { canSendSmsInZones, SEND_WINDOW_END_HOUR, smsZonesFor } from "./smsQuietHours.js";

/**
 * Idle texts — the decision whether a parked, idling truck's driver gets a text NOW
 * (docs/plans/maintenance/IDLE-TEXTS-PLAN.md D-IT4, owner rulings Q-IT1–Q-IT9 of 2026-11-30, "as recommended").
 *
 * ── FAIL CLOSED ──────────────────────────────────────────────────────────────────────────────────
 * A text goes out only when EVERY check passes; a fact we do not have is a reason NOT to send, never a
 * reason to send. The goal is less idling (owner, 2026-11-30), and a driver texted while waiting at a dock
 * or sleeping in the cold stops reading the texts — so a wrong text costs more than a missed one.
 *
 * ── EVALUATED EVERY MINUTE ───────────────────────────────────────────────────────────────────────
 * The detector (IT3) asks this once a minute for every open episode. "Not now" is not final: a stop
 * excused for its first 60 minutes, or held by quiet hours, is asked again a minute later, so the text
 * goes out the first minute every check passes. The answer's `reason` is what the Idling tab shows.
 *
 * ── DERIVED, NOT RESTATED (D-IT6) ────────────────────────────────────────────────────────────────
 * Weather and PTO are the idle engine's `classifyIdleEvent`; quiet hours and the zones of a split state
 * are the texting line's `canSendSmsInZones` / `smsZonesFor`; distance is the idle engine's
 * `metersBetween`. Only the rules the owner ruled for THIS feature are numbers here.
 *
 * Pure: the clock is an argument, no I/O.
 */

/** When the texts go, in minutes of continuous idle (Q-IT7: Samsara's app message at 15 gets 5 minutes first). */
export const IDLE_TEXT_FIRST_AT_MIN = 20;
/** The second text, if the truck is still idling (Q-IT5: 67% of idle hours are in stops of 2 h or more). */
export const IDLE_TEXT_SECOND_AT_MIN = 60;
/**
 * …and never sooner than this after the stop's previous text: the gap the two marks above leave (20 → 60).
 * Measured from idle start alone, a truck first judged past 60 minutes — at the detector's first minute
 * after a deploy, or after a hold lifts — earned its "first" and its "second" one minute apart: production's
 * first tick, 2026-12-01 18:46–18:47 CT, recorded that for trucks 675, 699, 706 and 781.
 */
export const IDLE_TEXT_SECOND_GAP_MIN = IDLE_TEXT_SECOND_AT_MIN - IDLE_TEXT_FIRST_AT_MIN;
/**
 * D-IT12: a text "did not work" when the truck is still idling this long after it — the mark at which a
 * follow-up line to call opens, and at which the Idling tab paints the stop red (2026-12-01).
 */
export const IDLE_CALL_AFTER_TEXT_MIN = 30;
/** At most this many texts in one stop: first, second, and the evening one. */
export const IDLE_TEXT_MAX_PER_EPISODE = 3;
/** At most this many texts to one driver in a day, across every stop. */
export const IDLE_TEXT_MAX_PER_DRIVER_DAY = 4;
/** A new stop's first text waits this long after the driver's previous idle text. */
export const IDLE_TEXT_DRIVER_GAP_MIN = 60;
/** The evening text goes this many minutes before the texting window closes (Q-IT5, the night idling). */
export const IDLE_TEXT_EVENING_LEAD_MIN = 15;

/** A stop of the truck's own load excuses this long (Q-IT2: a typical dock wait is 60 min). */
export const AT_STOP_EXCUSED_MIN = 60;
/** Our yard or shop excuses this long (Q-IT3: warm-up and pre-trip). */
export const AT_YARD_EXCUSED_MIN = 30;
/** A driver off duty or in the sleeper is on a break for this long (Q-IT1: the 30-minute break, plus margin). */
export const BREAK_EXCUSED_MIN = 35;
/** A truck with no APU, its driver in the sleeper, below this air temperature: the engine is the only heat (Q-IT8). */
export const SLEEPER_COLD_F = 35;

/** How near a stop of the truck's own load counts as "at the stop". */
export const AT_STOP_METERS = 800;
/** ...and when: from this long before the stop's arrival or appointment to this long after it ends (D-IT4 check 3). */
export const AT_STOP_EARLY_MIN = 6 * 60;
export const AT_STOP_LATE_MIN = 2 * 60;
/** How far a truck may drift and still be in the same stop (a GPS fix wanders; a truck that moved did not idle there). */
export const SAME_PLACE_METERS = 150;
/** The newest position must be this fresh, and HOS this fresh, or the decision has no live facts. */
export const POSITION_FRESH_MS = 2 * 60_000;
export const HOS_FRESH_MS = 10 * 60_000;

export type IdleTextKind = "first" | "second" | "evening";

/**
 * The message category every idle message belongs to (OPERATIONS-ORCHESTRATOR-PLAN D-ORC37): the case category
 * the idling playbook's cases carry (`FOLLOW_UP_CATEGORIES`' `idling`, D-ORC41). A STOP to an idle message opts
 * the driver out of THIS category on every channel; safety and dispatch messages are other categories.
 */
export const IDLE_MESSAGE_CATEGORY = "idling" as const satisfies DriverMessageCategory;

/**
 * The template key an idle message carries, `idling.<channel>.<kind>` (`idling.text.first`). The category is the
 * key's namespace (`driverMessageCategory`), and the driver line's STOP reads it back from the ledger row this
 * key lands on (`communications.template_key`) to record the category opt-out. Before 2026-12-03 both idle
 * senders wrote `idle_text_<kind>` or no key at all, which `driverMessageCategory` reads as uncategorised: a STOP
 * to an idle text stopped the number but recorded no `idling` opt-out, so the app channel would not have heard it
 * (ORC-M4's log, "For other lanes" P2b items 1 and 8). Every idle sender builds its key here, so none spells it.
 */
export function idleMessageTemplateKey(kind: IdleTextKind, channel: "text" | "app" = "text"): string {
  return driverMessageTemplateKey(IDLE_MESSAGE_CATEGORY, `${channel}.${kind}`);
}

/** Every reason a text is not sent now. The Idling tab shows its label. */
export const IDLE_TEXT_HOLDS = {
  not_idle: "The engine is not idling",
  moved: "The truck moved",
  counting: "Idling, not long enough yet",
  stale_position: "No live data from the truck",
  at_stop: "Waiting at a pickup or delivery",
  at_yard: "At our yard or shop",
  on_break: "On a break",
  hos_unknown: "HOS status unknown",
  sleeper_cold: "Cold night in the sleeper, no APU",
  extreme_temperature: "Extreme temperature",
  temperature_unknown: "Temperature unknown",
  pto_running: "PTO running",
  pto_unknown: "PTO status unknown",
  no_driver: "No driver on the truck",
  two_drivers: "Two drivers logged into the truck",
  drivers_disagree: "Samsara and HOS name different drivers",
  no_phone: "No phone number",
  no_consent: "The driver has not agreed to texts",
  stopped: "The driver replied STOP",
  quiet_hours: "Outside texting hours",
  episode_done: "All texts for this stop sent",
  driver_cap: "Driver reached today's text limit",
  driver_gap: "Driver was texted less than an hour ago",
  not_due: "Next text not due yet",
  /** D-IT5: the live re-check seconds before the send found the engine off, not idling, or the truck gone. */
  stopped_before_text: "Stopped before the text",
  /** The carrier's line refused or failed it; the tab shows it rather than a "Texted" that never arrived. */
  send_failed: "The text could not be sent",
  /** D-ORC45: the idling worker owns this org's idle messages now; IDLE-TEXTS sends nothing (`idleTextsHandedOver`). */
  handed_to_playbook: "Handled by the idling worker",
} as const;
export type IdleTextHold = keyof typeof IDLE_TEXT_HOLDS;

export type DutyStatus = "off_duty" | "sleeper" | "driving" | "on_duty" | "yard_move" | "personal_conveyance";

/**
 * A stop of the truck's current or next load, with the window the plan gives it (D-IT4 check 3).
 *
 * Coordinates may be missing: McLeod sends a stop before it is geocoded. Such a stop cannot be measured
 * against, so it excuses the truck only when McLeod says the truck arrived there and has not left —
 * then the truck is at it whatever the map would say, and a missing fact must hold, never send (IT3).
 */
export interface LoadStopFact {
  lat: number | null;
  lng: number | null;
  /** McLeod's arrival, else the appointment start. */
  arrivedOrDueAt: string | null;
  /** McLeod's departure, else the appointment end, else start. */
  leftOrEndsAt: string | null;
  /** McLeod says arrived and not departed: the truck is at this stop, whatever the clock says. */
  arrivedNotDeparted: boolean;
}

/** A Samsara address tagged `yard` — its own geofence, read from Samsara (owner tags more there). */
export type YardFence = { kind: "circle"; center: LatLng; radiusMeters: number } | { kind: "polygon"; points: LatLng[] };

export interface IdleTextFacts {
  now: Date;
  /** The episode as the detector tracks it. */
  episode: {
    /** When the ECU's state turned Idle (`engine_state_at`). */
    idleSince: string;
    /** Where the truck stood when it turned Idle. */
    startedAt: LatLng;
    /** The newest live sample. */
    latest: LatLng & { sampledAt: string; engineState: "On" | "Idle" | "Off" | null; speedMph: number | null };
    /** Texts already sent in this episode. */
    textsSent: { kind: IdleTextKind; at: string }[];
    /** The truck's state, from its newest position (", IL, 60160"), for the recipient's time zones. */
    state: string | null;
  };
  /**
   * `othersOnTruck`: more drivers Samsara says are logged into the same truck (a team). Which of them
   * idles it is not a fact we have, so the stop is held rather than one of them texted at a guess.
   */
  hos: { dutyStatus: DutyStatus; fetchedAt: string; samsaraDriverId: string; onThisTruck: boolean; othersOnTruck?: number } | null;
  /** The Samsara idle incident's driver, when an incident is attached. */
  incidentDriverId: string | null;
  stops: LoadStopFact[];
  yards: YardFence[];
  airTempF: number | null;
  hasApu: boolean | null;
  ptoActive: boolean | null;
  /**
   * When Samsara observed the air temperature and the PTO input (D-ORC112: each fact carries its own source's time,
   * not the gather's). Null = no reading. Optional: the runs recorded before 2026-12-04 do not carry it.
   */
  observed?: { airTempAt: string | null; ptoAt: string | null };
  driver: {
    phone: string | null;
    /**
     * `driver_text_numbers` for that phone: agreed (current consent version), stopped, or nothing usable. Also
     * `stopped` when the driver opted out of `idling` messages (D-ORC37, `gatherIdleFacts`).
     */
    consent: "agreed" | "stopped" | "none";
    /** Idle texts already sent to this driver today and their times, across every stop. */
    idleTextsToday: string[];
  } | null;
}

export type IdleTextDecision = { send: IdleTextKind } | { hold: IdleTextHold };

/**
 * Rolling, as the live map's "stopped" rule has it (`STOPPED_SPEED_MPH`), never "any speed above 0": a GPS
 * speed jitters on a parked truck — truck 699, idling at a Georgia stop, reported 0.4 mph by GPS on
 * 2026-12-01 and had its stop ended "moved" while it stood still. Real movement is also caught by distance.
 */
export const isRolling = (speedMph: number | null) => (speedMph ?? 0) > STOPPED_SPEED_MPH;

const minutesBetween = (from: string, to: Date) => (to.getTime() - Date.parse(from)) / 60_000;

/** The gate's yard test, exported so the idling replay corpus (ORC-I0) can anonymise a yard without restating it. */
export function insideFence(p: LatLng, f: YardFence): boolean {
  if (f.kind === "circle") return metersBetween(p, f.center) <= f.radiusMeters;
  // Ray casting on lat/lng — exact enough for a yard a few hundred metres across.
  let inside = false;
  for (let i = 0, j = f.points.length - 1; i < f.points.length; j = i++) {
    const a = f.points[i]!;
    const b = f.points[j]!;
    if (a.lat > p.lat !== b.lat > p.lat && p.lng < ((b.lng - a.lng) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lng) inside = !inside;
  }
  return inside;
}

/**
 * One stop of the truck's own load excuses the truck now: within AT_STOP_METERS, in the stop's time window (or the plan
 * says the truck is there). Exported so the idling worker's `stop_context` answers per stop from this, never a copy.
 */
export function atLoadStopNow(p: LatLng, s: LoadStopFact, now: Date): boolean {
  const before = AT_STOP_EARLY_MIN * 60_000;
  const after = AT_STOP_LATE_MIN * 60_000;
  if (s.lat === null || s.lng === null) return s.arrivedNotDeparted;
  if (metersBetween(p, { lat: s.lat, lng: s.lng }) > AT_STOP_METERS) return false;
  if (s.arrivedNotDeparted) return true;
  const start = s.arrivedOrDueAt ? Date.parse(s.arrivedOrDueAt) : NaN;
  const end = s.leftOrEndsAt ? Date.parse(s.leftOrEndsAt) : start;
  if (!Number.isFinite(start)) return false;
  return now.getTime() >= start - before && now.getTime() <= end + after;
}

function atOwnStop(p: LatLng, stops: readonly LoadStopFact[], now: Date): boolean {
  return stops.some((s) => atLoadStopNow(p, s, now));
}

/** Which text is due now, before any check about the driver or the hour. */
function dueText(idleMin: number, sent: IdleTextFacts["episode"]["textsSent"], now: Date, zones: readonly string[]): IdleTextKind | IdleTextHold {
  if (sent.length >= IDLE_TEXT_MAX_PER_EPISODE) return "episode_done";
  const has = (k: IdleTextKind) => sent.some((t) => t.kind === k);
  const lastAt = sent.length ? Math.max(...sent.map((t) => Date.parse(t.at))) : null;
  // The evening text: the window closes soon and the truck has idled past the first text's mark. It stands
  // for the night that follows, when no text may go (half the idle hours start outside 9–20).
  const closingSoon = canSendSmsInZones(now, zones) && !canSendSmsInZones(new Date(now.getTime() + IDLE_TEXT_EVENING_LEAD_MIN * 60_000), zones);
  if (closingSoon && idleMin >= IDLE_TEXT_FIRST_AT_MIN && !has("evening") && (lastAt === null || now.getTime() - lastAt >= 30 * 60_000)) return "evening";
  if (!has("first") && !has("evening")) return idleMin >= IDLE_TEXT_FIRST_AT_MIN ? "first" : "counting";
  if (!has("second") && idleMin >= IDLE_TEXT_SECOND_AT_MIN && lastAt !== null && now.getTime() - lastAt >= IDLE_TEXT_SECOND_GAP_MIN * 60_000) return "second";
  return "not_due";
}

/**
 * Text now, or why not. The checks run in the order the plan lists them (D-IT4); the first that fails
 * is the reason, so the tab names the most basic one.
 */
export function idleTextDecision(f: IdleTextFacts): IdleTextDecision {
  const { now, episode: e } = f;
  if (e.latest.engineState !== "Idle") return { hold: "not_idle" };
  if (isRolling(e.latest.speedMph) || metersBetween(e.startedAt, e.latest) > SAME_PLACE_METERS) return { hold: "moved" };
  if (now.getTime() - Date.parse(e.latest.sampledAt) > POSITION_FRESH_MS) return { hold: "stale_position" };

  const idleMin = minutesBetween(e.idleSince, now);
  if (idleMin < IDLE_TEXT_FIRST_AT_MIN) return { hold: "counting" };

  // Reasons that excuse a stop for its first stretch (Q-IT1–Q-IT3), then the normal rule applies.
  if (idleMin < AT_STOP_EXCUSED_MIN && atOwnStop(e.latest, f.stops, now)) return { hold: "at_stop" };
  if (idleMin < AT_YARD_EXCUSED_MIN && f.yards.some((y) => insideFence(e.latest, y))) return { hold: "at_yard" };

  if (!f.hos || now.getTime() - Date.parse(f.hos.fetchedAt) > HOS_FRESH_MS) return { hold: "hos_unknown" };
  if (!f.hos.onThisTruck) return { hold: "no_driver" };
  if ((f.hos.othersOnTruck ?? 0) > 0) return { hold: "two_drivers" };
  const resting = f.hos.dutyStatus === "off_duty" || f.hos.dutyStatus === "sleeper";
  if (resting && idleMin < BREAK_EXCUSED_MIN) return { hold: "on_break" };
  if (f.hos.dutyStatus === "sleeper" && f.hasApu !== true && f.airTempF !== null && f.airTempF < SLEEPER_COLD_F) return { hold: "sleeper_cold" };

  if (f.ptoActive === null) return { hold: "pto_unknown" };
  const weather = classifyIdleEvent({ durationSec: idleMin * 60, ptoActive: f.ptoActive, airTempF: f.airTempF, hasApu: f.hasApu });
  if (weather === "productive") return { hold: "pto_running" };
  if (weather === "justified") return { hold: "extreme_temperature" };
  if (weather === "undetermined") return { hold: "temperature_unknown" };

  if (f.incidentDriverId && f.incidentDriverId !== f.hos.samsaraDriverId) return { hold: "drivers_disagree" };
  if (!f.driver) return { hold: "no_driver" };
  if (!f.driver.phone) return { hold: "no_phone" };
  if (f.driver.consent === "stopped") return { hold: "stopped" };
  if (f.driver.consent !== "agreed") return { hold: "no_consent" };

  const zones = smsZonesFor(e.state);
  const due = dueText(idleMin, e.textsSent, now, zones);
  if (due !== "first" && due !== "second" && due !== "evening") return { hold: due };
  if (!canSendSmsInZones(now, zones)) return { hold: "quiet_hours" };
  if (f.driver.idleTextsToday.length >= IDLE_TEXT_MAX_PER_DRIVER_DAY) return { hold: "driver_cap" };
  // Between stops, not within one: a stop's own texts are spaced by `dueText`.
  const lastOther = f.driver.idleTextsToday.filter((t) => !e.textsSent.some((s) => s.at === t)).map(Date.parse);
  if (e.textsSent.length === 0 && lastOther.some((t) => now.getTime() - t < IDLE_TEXT_DRIVER_GAP_MIN * 60_000)) return { hold: "driver_gap" };
  return { send: due };
}

/**
 * The text (D-IT8). Names the carrier and STOP, as the carriers require. English for now (Q-IT6). Short
 * enough for one SMS segment with a four-digit unit and a long carrier name.
 */
export function idleTextMessage(carrier: string, unit: string, minutes: number, kind: IdleTextKind): string {
  const who = carrier.trim() || "Your carrier";
  const mins = Math.max(IDLE_TEXT_FIRST_AT_MIN, Math.floor(minutes));
  if (kind === "evening") {
    return `${who}: truck ${unit} has been idling ${mins} min while parked. If you are stopping for the night and don't need the engine, please turn it off. Reply STOP to end.`;
  }
  return `${who}: truck ${unit} has been idling ${mins} min while parked. If you don't need the engine, please turn it off. Reply STOP to end.`;
}

/** The state from a Samsara formatted location ("…, Elgin, IL, 60123" / "E-470, CO, 80019"). */
export function stateFromFormattedLocation(location: string | null | undefined): string | null {
  const m = /,\s*([A-Z]{2})(?:,\s*\d{5}(?:-\d{4})?)?\s*$/.exec(location ?? "");
  return m ? m[1]! : null;
}

/** For the tab and the plan's log: the texting window's last hour, so the evening text can be explained. */
export const IDLE_TEXT_WINDOW_END_HOUR = SEND_WINDOW_END_HOUR;
