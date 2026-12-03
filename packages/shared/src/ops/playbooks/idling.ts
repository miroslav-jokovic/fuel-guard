import { messageDriverAction, nextDriverChannel, textDriverAction, type DriverChannelStep } from "../../driverMessagingContract.js";
import { IDLE_EPISODE_STALE_MIN } from "../../idleTextsDetect.js";
import { openCaseAction } from "../../followUpCaseAction.js";
import {
  IDLE_CALL_AFTER_TEXT_MIN,
  IDLE_TEXT_HOLDS,
  IDLE_TEXT_MAX_PER_DRIVER_DAY,
  IDLE_TEXT_MAX_PER_EPISODE,
  IDLE_TEXT_SECOND_GAP_MIN,
  idleTextDecision,
  smsReach,
  type IdleTextFacts,
  type IdleTextHold,
  type IdleTextKind,
  type IdleTextReach,
} from "../../idleTexts.js";
import { canSendSmsInZones, SEND_WINDOW_END_HOUR, SEND_WINDOW_START_HOUR, smsZonesFor } from "../../smsQuietHours.js";
import { definePlaybook, type OpsGateResult } from "../playbookContract.js";

/**
 * The `idling` playbook (OPERATIONS-ORCHESTRATOR-PLAN D-ORC21.1, steps ORC-P1, ORC-P2 and ORC-P2b): IDLE-TEXTS
 * (D-IT1–D-IT12) ported onto the engine. Its message gate IS `idleTextDecision` — not a copy and not a
 * re-statement — so the playbook and the idle-texts tick answer the same facts the same way, and P1's parity week
 * measures the ENGINE around the gate (freshness, re-checks, limits, the run's life), not two versions of the rules.
 *
 * ── WHAT IT NEVER DOES ───────────────────────────────────────────────────────────────────────────────
 * - In Watch it sends nothing and opens nothing: the runner records `would_act` and never reaches an executor.
 *   A mode above Watch is set only by the owner's promotion (ORC-K4/K5) — after P1's parity week, IT6, the pilot
 *   list (Q-ORC5), the reviews (D-ORC31) and, for `act`, counsel (Q-ORC4) — and only for pilot trucks (D-ORC34).
 * - It never messages a driver IDLE-TEXTS also messages (`idlingHandover.ts`, D-ORC45: one-way).
 *
 * ── VERSION 2 (ORC-P2): THE CHANNEL CHOICE REPLACES THE SMS CONSENT CHECK ──────────────────────────
 * - **Reach (D-IT4 check 9) is asked of our channels, not of the driver line alone** (`idlingReach`). A driver
 *   whose app is live (`driverAppLive`, lane M's one rule) is reached in the app, whatever their texting consent;
 *   one without a live app only on an `agreed` number. A STOP holds on both — see `idlingReach`.
 * - **The channel is `nextDriverChannel`'s** (D-ORC18, lane M), read in `idlingChannel`.
 * - **Real consent, in every mode** (no `watchFacts`): the channel choice must not guess a channel.
 *
 * ── VERSION 3 (ORC-P2b): IDLING COMPLETE ────────────────────────────────────────────────────────────
 * The gate now acts on THREE things, each a step of its own (`idlingDue`), each recorded `would_act` in Watch:
 * 1. **A message** (`first`, `second`, `evening`): `idleTextDecision`'s send, by the channel D-ORC18 names.
 * 2. **The SMS fallback** (`<kind>_sms`, D-ORC18, ORC-M4): the stop's newest app message, still unread
 *    `IDLING_APP_UNREAD_WAIT_MIN` after it was posted, goes again as a text — only to an `agreed` number, only in
 *    texting hours (`nextDriverChannel` with the read state lane M's `messageReadState` reads). In Watch no app
 *    message is ever posted, so there is no read state and the fallback never comes due: inert by construction.
 * 3. **The call line** (`call`, D-IT12, D-ORC40): `IDLE_CALL_AFTER_TEXT_MIN` after the stop's FIRST message — the
 *    same mark at which the Idling tab paints the stop red (`idleEpisodeRows.ts`) — while the truck still idles
 *    unexcused, one desk line per stop, opened through lane C's capability `followups.open_case` (never a direct
 *    `openOrAttachCase`, which would need its own copy of the mode rule). Source `idle_episode`, the run's id.
 * "Still idling unexcused" is the gate's own answer: a send, or a hold that only says the next message is not
 * due or may not go (`IDLING_STILL_IDLING_HOLDS`). An excuse (a dock, a break, PTO, the cold) or a missing fact
 * opens no line and sends no fallback — the same fail-closed rule as the message.
 *
 * The category is `idling` (ORC-C4 added it to FOLLOW_UP_CATEGORIES), so every message's template key carries it
 * and a STOP to any of them opts the driver out of idling on every channel (D-ORC37, `idleMessageTemplateKey`).
 * A driver opted out is judged `stopped` by the facts (`gatherIdleFacts`): the gate holds before planning.
 */

/**
 * Holds the gate never returns: the send path's two (D-IT5), and the handover word idle texts records for a
 * truck this playbook has taken over (ORC-P2). They are not this playbook's hold reasons.
 */
const SEND_PATH_HOLDS = ["stopped_before_text", "send_failed", "handed_to_playbook"] as const;
export type IdlingHold = Exclude<IdleTextHold, (typeof SEND_PATH_HOLDS)[number]>;

/** Every hold `idleTextDecision` can return, in its declaration order. */
export const IDLING_HOLDS = (Object.keys(IDLE_TEXT_HOLDS) as IdleTextHold[]).filter(
  (h): h is IdlingHold => !(SEND_PATH_HOLDS as readonly string[]).includes(h),
);

/**
 * The one FINAL hold: the driver replied STOP, and asking again changes nothing for this stop. Every other hold
 * is "not yet", because IDLE-TEXTS asks the gate again every minute for as long as the stop lasts — counting to
 * 20 minutes, a dock's first hour, quiet hours, the next text not due, a live fact missing this minute. Ending
 * the run on one of those would end the playbook's watch over a stop IDLE-TEXTS is still judging (ORC-K3b).
 */
export const IDLING_FINAL_HOLDS: readonly IdlingHold[] = ["stopped"];

/** The stop's newest app message that has had no SMS fallback yet, with the driver's read state (ORC-M4). */
export interface IdlingAppMessage {
  kind: IdleTextKind;
  postedAt: string;
  read: boolean;
}

export interface IdlingFacts {
  /** The episode is still open: the signal. Closed = the stop ended (engine off, moved on, or a data gap). */
  open: boolean;
  /** The truck's newest live sample: the one fact the ENGINE checks for age (D-ORC6); the gate checks the rest. */
  position: { sampledAt: string } | null;
  /** What the gate judges, as IDLE-TEXTS builds it. Null once the episode closed. */
  gate: IdleTextFacts | null;
  /** For the message: the driver the gate found on the truck, the carrier's name, the unit, minutes idling. */
  driverId: string | null;
  /** D-ORC18: the driver's app is live (lane M's `driverAppLive`). False when we do not know who is driving. */
  hasLiveApp: boolean;
  carrier: string;
  unitNumber: string;
  idleMinutes: number;
  /** v3 — the case's subject (D-IT12): Samsara's id for the truck, as the desk keys a truck line. */
  samsaraVehicleId: string | null;
  /** v3 — D-ORC37/D-ORC33: the driver opted out of `idling` messages. Null when no driver was read. */
  optedOut: boolean | null;
  /** v3 — D-ORC35/D-ORC33: lane C's `vehicleInShop` said the truck is in the shop. Null when it was not asked. */
  inShop: boolean | null;
  /** v3 — the SMS fallback's input (see `IdlingAppMessage`); null when the stop has none to fall back from. */
  appMessage: IdlingAppMessage | null;
  /** v3 — the stop's call line was already opened (or, in Watch, would have been): one per stop. */
  called: boolean;
}

/**
 * D-IT4 check 9 as the playbook asks it (ORC-P2). A live app reaches the driver in our own thread, which needs
 * no texting consent (D-ORC18; counsel confirms in-app messages are outside TCPA before `act`, Q-ORC4). Without
 * one, the driver line's own answer (`smsReach`).
 *
 * A STOP holds on BOTH channels: ruled 2026-12-03 (Q-ORC16, D-ORC37) — a STOP ends idling messages on SMS and in
 * the app, and other categories continue. A category opt-out reaches the gate as `consent: "stopped"`
 * (`gatherIdleFacts`), so the number's STOP and the category's are one hold here.
 */
export function idlingReach(hasLiveApp: boolean): IdleTextReach {
  return (d) => (hasLiveApp ? (d.consent === "stopped" ? "stopped" : null) : smsReach(d));
}

/** The message a send would be, or the reason not — the one place the playbook reads the gate's answer. */
export function idlingDecision(f: IdlingFacts): { send: IdleTextKind } | { hold: IdlingHold } {
  // A closed episode never reaches here (`resolved` runs first); a null gate answers as the gate does for a
  // truck no longer idling, so the function is total.
  if (!f.gate) return { hold: "not_idle" };
  return idleTextDecision(f.gate, idlingReach(f.hasLiveApp)) as { send: IdleTextKind } | { hold: IdlingHold };
}

/**
 * Which channel a NEW message goes by: `nextDriverChannel` (D-ORC18), asked with this stop's facts and no app
 * message yet for this kind — our app when it is live, else SMS to an agreed number in texting hours.
 */
export function idlingChannel(f: IdlingFacts): DriverChannelStep {
  const g = f.gate;
  return nextDriverChannel({
    hasLiveApp: f.hasLiveApp,
    appMessage: null,
    smsFallbackAllowed: false,
    numberState: g?.driver?.consent ?? "none",
    inTextingHours: g ? canSendSmsInZones(g.now, smsZonesFor(g.episode.state)) : false,
  });
}

/** The capability each sending channel is (lane M's actions); a step that sends nothing has none. */
export function idlingCapability(step: DriverChannelStep): string | null {
  if (step.step === "driver_app") return messageDriverAction.key;
  if (step.step === "sms") return textDriverAction.key;
  return null;
}

/**
 * The SMS fallback's wait (D-ORC18 "unread after the playbook's wait"): the playbook's own re-check after a
 * message, D-ORC21.1's 15 minutes. An app message the driver has not opened by the time the playbook would look
 * again did not reach them.
 */
export const IDLING_APP_UNREAD_WAIT_MIN = 15;

/** The call line's step key, and each kind's SMS fallback's. */
export const IDLING_CALL_STEP = "call";
export const idlingFallbackStep = (kind: IdleTextKind) => `${kind}_sms`;

/**
 * The gate's holds that still mean "this truck is idling here, unexcused, and we know it": only the next
 * message is not due, or may not go now (window, caps, spacing, all sent). Every other hold is an excuse (dock,
 * yard, break, PTO, temperature, the cold sleeper), a missing fact, or a driver nobody may message — and then
 * neither the fallback nor the call line comes due. Fail closed, as the message itself is (D-IT4).
 */
export const IDLING_STILL_IDLING_HOLDS: readonly IdlingHold[] = ["not_due", "episode_done", "quiet_hours", "driver_cap", "driver_gap"];

/** What comes due this cycle (v3, see the header). Each is null/false when not. */
export interface IdlingDue {
  /** A new message: its kind and the capability its channel is. */
  message: { kind: IdleTextKind; capability: string; channel: "app" | "text" } | null;
  /** The SMS fallback for this kind's unread app message. Superseded by a new message due the same cycle. */
  fallback: IdleTextKind | null;
  call: boolean;
}

export function idlingDue(f: IdlingFacts): IdlingDue {
  const d = idlingDecision(f);
  const g = f.gate;
  const none: IdlingDue = { message: null, fallback: null, call: false };
  if (!g || !f.driverId) return none;
  const stillIdling = "send" in d || IDLING_STILL_IDLING_HOLDS.includes(d.hold);
  if (!stillIdling) return none;

  let message: IdlingDue["message"] = null;
  if ("send" in d) {
    const channel = idlingChannel(f);
    const capability = idlingCapability(channel);
    if (capability) message = { kind: d.send, capability, channel: channel.step === "driver_app" ? "app" : "text" };
  }

  let fallback: IdleTextKind | null = null;
  const app = f.appMessage;
  if (!message && app && !app.read) {
    const waitOver = g.now.getTime() - Date.parse(app.postedAt) >= IDLING_APP_UNREAD_WAIT_MIN * 60_000;
    const step = nextDriverChannel({
      hasLiveApp: f.hasLiveApp,
      appMessage: { read: false, waitOver },
      smsFallbackAllowed: true,
      numberState: g.driver?.consent ?? "none",
      inTextingHours: canSendSmsInZones(g.now, smsZonesFor(g.episode.state)),
    });
    if (step.step === "sms") fallback = app.kind;
  }

  const firstAt = g.episode.textsSent.length ? Math.min(...g.episode.textsSent.map((t) => Date.parse(t.at))) : null;
  const call = !f.called && f.samsaraVehicleId !== null && firstAt !== null && g.now.getTime() - firstAt >= IDLE_CALL_AFTER_TEXT_MIN * 60_000;
  return { message, fallback, call };
}

function gate(f: IdlingFacts): OpsGateResult<IdlingHold> {
  const due = idlingDue(f);
  if (due.message || due.fallback || due.call) return { act: true };
  const d = idlingDecision(f);
  // A send no channel can carry: `idlingReach` and `idlingChannel` read the same facts, so this is unreachable;
  // if they ever disagree, the honest answer is that no channel may reach the driver — never an empty act.
  return "hold" in d ? d : { hold: "no_consent" };
}

/**
 * D-ORC38: how long a decided message may wait for its moment — until the texting window opens again, the night
 * the window is shut (20:00 → 09:00, the line's own hours), and only while the stop is still open: the gate runs
 * again before the deferred send, and a stop that ended cancels it.
 */
export const IDLING_MAX_DEFER_MIN = (24 - SEND_WINDOW_END_HOUR + SEND_WINDOW_START_HOUR) * 60;

/** Each hold in the gate's words — IDLE-TEXTS' own, so the desk and the Idling tab say the same thing (K4b). */
export const IDLING_HOLD_LABELS = Object.fromEntries(IDLING_HOLDS.map((h) => [h, IDLE_TEXT_HOLDS[h]])) as Record<IdlingHold, string>;

export const idlingPlaybook = definePlaybook<IdlingFacts, IdlingHold>({
  key: "idling",
  label: "Idling",
  // 2 (ORC-P2): reach is asked of our channels, with the real consent; the actions are the two channels'.
  // 3 (ORC-P2b): the SMS fallback after an unread app message, the call line, the `idling` category.
  version: 3,
  signals: ["idle_episodes"],
  // A stop whose truck has been silent this long is ended `stale` by the episode tier (`episodeStep`); the gate's
  // own 2-minute freshness (`stale_position`) is a "not yet" hold inside that.
  facts: [{ key: "position", maxAgeMs: IDLE_EPISODE_STALE_MIN * 60_000, source: "samsara_positions" }],
  holdReasons: IDLING_HOLDS,
  holdLabels: IDLING_HOLD_LABELS,
  recheckHolds: IDLING_HOLDS.filter((h) => !IDLING_FINAL_HOLDS.includes(h)),
  // IDLE-TEXTS' cadence (D-IT2: "a minute late is the precision asked for").
  holdRecheckMin: 1,
  gate,
  actions: [messageDriverAction.key, textDriverAction.key, openCaseAction.key],
  // P1/P2 rechecked 15 minutes after a message (D-ORC21.1). v3's call line is an acting cycle of its own, 30 minutes
  // after the stop's first message, and the second message is due 40 after it: a 15-minute wait from the call line
  // sent the second 5 minutes late (idling.test.ts's parity scenarios caught it). The wait after an act is
  // therefore the gap between the two, derived, so it can never pass over the next message the gate would send; the
  // minutes between are "not yet" re-checks, which spend no attempt and write no row while the facts are
  // unchanged (D-ORC43).
  recheckAfterMin: IDLE_TEXT_SECOND_GAP_MIN - IDLE_CALL_AFTER_TEXT_MIN,
  maxDeferMin: IDLING_MAX_DEFER_MIN,
  // One acting cycle per message a stop may get (first, second, evening), one per SMS fallback of each, and the
  // call line; after the last, a person's turn — the call line is already on the desk by then (D-IT12).
  maxAttempts: IDLE_TEXT_MAX_PER_EPISODE * 2 + 1,
  // The ladder is C3's (D-ORC22); the minutes per rung are the owner's (Q-ORC8). No rung is declared: the call
  // line is the human checkpoint, and a rung's role must be one that can open the maintenance desk, which lists
  // `idling` (D-ORC41) — the owner's minutes come first.
  escalation: [],
  // ORC-C4 added `idling` to FOLLOW_UP_CATEGORIES (0684's CHECK had it): P1/P2's labelled `maintenance`
  // workaround is removed here, before any case is opened. The maintenance desk lists it (D-ORC41).
  caseCategory: "idling",
  severityOf: () => "normal",
  weeklyReport: { metrics: ["would_text", "holds_by_reason", "parity_with_idle_texts", "repeat_idlers"] },
  limits: {
    perDriverPerDay: IDLE_TEXT_MAX_PER_DRIVER_DAY,
    // Estimate, labelled: every truck of a ~150-truck fleet at its daily driver cap is 600. A day beyond that is
    // a detector or gate bug, and the engine holds and stops rather than counting on (OWASP ASI08).
    perOrgPerDay: 600,
  },
});
