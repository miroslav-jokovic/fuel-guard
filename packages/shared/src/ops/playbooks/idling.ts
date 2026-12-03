import { messageDriverAction, nextDriverChannel, textDriverAction, type DriverChannelStep } from "../../driverMessagingContract.js";
import { IDLE_EPISODE_STALE_MIN } from "../../idleTextsDetect.js";
import {
  IDLE_TEXT_HOLDS,
  IDLE_TEXT_MAX_PER_DRIVER_DAY,
  IDLE_TEXT_MAX_PER_EPISODE,
  idleTextDecision,
  smsReach,
  type IdleTextFacts,
  type IdleTextHold,
  type IdleTextKind,
  type IdleTextReach,
} from "../../idleTexts.js";
import { canSendSmsInZones, smsZonesFor } from "../../smsQuietHours.js";
import { definePlaybook, type OpsGateResult } from "../playbookContract.js";

/**
 * The `idling` playbook (OPERATIONS-ORCHESTRATOR-PLAN D-ORC21.1, steps ORC-P1 and ORC-P2): IDLE-TEXTS
 * (D-IT1–D-IT12) ported onto the engine, merged in WATCH. Its gate IS `idleTextDecision` — not a copy and not a re-statement — so the
 * playbook and the idle-texts tick answer the same facts the same way, and the 7-day parity check measures the
 * ENGINE around the gate (freshness, re-checks, limits, the run's life), not two versions of the rules.
 *
 * ── WHAT IT DOES NOT DO ──────────────────────────────────────────────────────────────────────────────
 * - In Watch it sends nothing: the runner records `would_act` and never reaches an executor. Lane M's two
 *   executors are registered since ORC-P2, so a mode above Watch — set only by the owner's promotion (ORC-K4),
 *   after the parity week, IT6, the pilot list (Q-ORC5) and counsel (Q-ORC4) — prepares or sends.
 * - It spaces messages by its OWN record (`recentActs`, world.ts), plus idle texts' real sends of the same stop.
 *   Idle texts stands aside for a truck the playbook has past Watch (`idlingHandover.ts`, D-ORC17).
 * - It opens no case. The call line (D-IT12) is blocked (below); the ladder is C3's.
 *
 * ── VERSION 2 (ORC-P2): THE CHANNEL CHOICE REPLACES THE SMS CONSENT CHECK ──────────────────────────
 * - **Reach (D-IT4 check 9) is asked of our channels, not of the driver line alone** (`idlingReach`). A driver
 *   whose app checked in within DRIVER_APP_LIVE_DAYS is reached in the app, whatever their texting consent; one
 *   without a live app only on an `agreed` number. A STOP still holds on both — see `idlingReach`.
 * - **The channel is `nextDriverChannel`'s** (D-ORC18, lane M), read once in `idlingChannel`, and the runtime
 *   plans `messaging.message_driver` or `messaging.text_driver` from it. Watch records which one it would use.
 * - **Real consent, in every mode.** P1 judged consent as IDLE-TEXTS' Watch does (`watchFacts`: an unrecorded
 *   number counts as agreed). The channel choice must not guess a channel, so v2 reads the real one. This is
 *   the one place v2's Watch decisions differ from IDLE-TEXTS' Watch: a driver with no live app and no agreed
 *   number is held `no_consent` here and would-texted there (orchestrator-log 2026-12-03-ORC-P2, "parity").
 * - **Not yet (named, not routed around):** the SMS fallback after an UNREAD app message needs the message's
 *   read state, which lane M records (`communication_events`) but exports no reader for; the call line
 *   (D-IT12) needs `idling` in FOLLOW_UP_CATEGORIES and a way for a run to open a case under the runner's mode.
 *   Both are in the log entry with their candidate answers.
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

export interface IdlingFacts {
  /** The episode is still open: the signal. Closed = the stop ended (engine off, moved on, or a data gap). */
  open: boolean;
  /** The truck's newest live sample: the one fact the ENGINE checks for age (D-ORC6); the gate checks the rest. */
  position: { sampledAt: string } | null;
  /** What the gate judges, as IDLE-TEXTS builds it in Watch. Null once the episode closed. */
  gate: IdleTextFacts | null;
  /** For the message: the driver the gate found on the truck, the carrier's name, the unit, minutes idling. */
  driverId: string | null;
  /**
   * D-ORC18: the driver's app checked in within DRIVER_APP_LIVE_DAYS (`lastAppCheckIns`, the same rule
   * `messaging.message_driver` refuses on). False when we do not know who is driving.
   */
  hasLiveApp: boolean;
  carrier: string;
  unitNumber: string;
  idleMinutes: number;
}

/**
 * D-IT4 check 9 as the playbook asks it (ORC-P2). A live app reaches the driver in our own thread, which needs
 * no texting consent (D-ORC18; counsel confirms in-app messages are outside TCPA before `act`, Q-ORC4). Without
 * one, the driver line's own answer (`smsReach`).
 *
 * A STOP holds on BOTH channels. It is the driver's answer to these very reminders, and pushing the same
 * reminder into their app after they said STOP on the line would read as ignoring it. Whether STOP on the line
 * should also silence the app is the owner's to rule (log entry, Q for the owner); until then the cautious
 * reading holds.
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
 * Which channel a due message goes by: `nextDriverChannel` (D-ORC18), asked with this stop's facts. The app
 * message's read state is not read yet (`appMessage: null`, see the header), so the answer is the FIRST
 * channel: our app when it is live, else SMS to an agreed number in texting hours.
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

function gate(f: IdlingFacts): OpsGateResult<IdlingHold> {
  const d = idlingDecision(f);
  return "send" in d ? { act: true } : d;
}

export const idlingPlaybook = definePlaybook<IdlingFacts, IdlingHold>({
  key: "idling",
  label: "Idling",
  // 2 (ORC-P2): reach is asked of our channels, with the real consent; the actions are the two channels'.
  version: 2,
  signals: ["idle_episodes"],
  // A stop whose truck has been silent this long is ended `stale` by IDLE-TEXTS (`episodeStep`); the gate's own
  // 2-minute freshness (`stale_position`) is a "not yet" hold inside that.
  facts: [{ key: "position", maxAgeMs: IDLE_EPISODE_STALE_MIN * 60_000, source: "samsara_positions" }],
  holdReasons: IDLING_HOLDS,
  recheckHolds: IDLING_HOLDS.filter((h) => !IDLING_FINAL_HOLDS.includes(h)),
  // IDLE-TEXTS' cadence (D-IT2: "a minute late is the precision asked for").
  holdRecheckMin: 1,
  gate,
  actions: [messageDriverAction.key, textDriverAction.key],
  // D-ORC21.1: recheck 15 minutes after a text.
  recheckAfterMin: 15,
  // One cycle per text a stop may get (first, second, evening); after the last, a person's turn (D-IT12).
  maxAttempts: IDLE_TEXT_MAX_PER_EPISODE,
  // The ladder is C3's (D-ORC22). No rung is declared: the playbook opens no case yet (header), and a rung's role
  // must be one that can open the desk for the case's category (C3 finding 1) — decided with the category.
  escalation: [],
  // WORKAROUND, labelled (CLAUDE.md "No workarounds"): the playbook's own category is `idling`. Migration 0684
  // allows it in the database (on production since the 2026-12-02 release); the shared FOLLOW_UP_CATEGORIES
  // does not have it yet, because the desk draws a tab per category and already has an Idling tab of stops
  // (lane C's call, log entry ORC-P2). Until it lands, `maintenance` is declared. It is inert: no version of
  // this playbook opens a case. Removed by: `idling` in FOLLOW_UP_CATEGORIES, then the next version here.
  caseCategory: "maintenance",
  severityOf: () => "normal",
  weeklyReport: { metrics: ["would_text", "holds_by_reason", "parity_with_idle_texts", "repeat_idlers"] },
  limits: {
    perDriverPerDay: IDLE_TEXT_MAX_PER_DRIVER_DAY,
    // Estimate, labelled: every truck of a ~150-truck fleet at its daily driver cap is 600. A day beyond that is
    // a detector or gate bug, and the engine holds and stops rather than counting on (OWASP ASI08).
    perOrgPerDay: 600,
  },
});
