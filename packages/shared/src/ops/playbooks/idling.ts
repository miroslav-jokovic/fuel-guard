import { IDLE_EPISODE_STALE_MIN } from "../../idleTextsDetect.js";
import type { IdlingWorkerFacts } from "./idlingWorkerFacts.js";
import {
  IDLE_TEXT_HOLDS,
  IDLE_TEXT_MAX_PER_DRIVER_DAY,
  IDLE_TEXT_MAX_PER_EPISODE,
  idleTextDecision,
  type IdleTextFacts,
  type IdleTextHold,
  type IdleTextKind,
} from "../../idleTexts.js";
import { OPS_DEFAULT_MODE, OPS_MODE_RANK, type OpsMode } from "../modes.js";
import { definePlaybook, type OpsGateResult } from "../playbookContract.js";

/**
 * The `idling` playbook (OPERATIONS-ORCHESTRATOR-PLAN D-ORC21.1, step ORC-P1): IDLE-TEXTS (D-IT1–D-IT12) ported
 * onto the engine, in WATCH. Its gate IS `idleTextDecision` — not a copy and not a re-statement — so the
 * playbook and the idle-texts tick answer the same facts the same way, and the 7-day parity check measures the
 * ENGINE around the gate (freshness, re-checks, limits, the run's life), not two versions of the rules.
 *
 * ── WHAT P1 IS NOT ───────────────────────────────────────────────────────────────────────────────────
 * - It sends nothing. With no executor registered and no promotion route (ORC-K4), a run can only record
 *   `would_act`; the engine holds `no_executor` on any higher mode.
 * - It does not read its own record for "texts already sent": `textsSent` and `idleTextsToday` still come from
 *   IDLE-TEXTS' `idle_texts` rows, because IDLE-TEXTS is still the writer. ORC-P2 freezes those writes and
 *   moves both to the communication ledger (D-ORC17), and replaces the SMS consent check with the channel
 *   choice (our driver app first, D-ORC18).
 * - It opens no case. The call line (D-IT12) is IDLE-TEXTS' until P2; the ladder is C3's.
 */

/** Holds only the send path produces (D-IT5), never the gate: they are not this playbook's hold reasons. */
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
  carrier: string;
  unitNumber: string;
  idleMinutes: number;
  /**
   * Where the truck stands, in Samsara's words (`vehicle_positions.formatted_location`): the worker's `{place}` slot
   * (D-ORC70). Optional so the runs recorded before ORC-I1 still parse; never read by the gate.
   */
  place?: string | null;
  /**
   * What the worker reads beyond the gate's facts (`idlingWorkerFacts.ts`), gathered once per turn. Absent on the
   * minute ticks and on every run recorded before ORC-I1 part 4; the tools then say each fact is unknown.
   */
  worker?: IdlingWorkerFacts | null;
}

/**
 * D-ORC45 (kept by v2 §5), the handover from IDLE-TEXTS: one-way. IDLE-TEXTS' send path is frozen for an org from the
 * moment the idling worker may act there, and nothing hands sending back — not a demotion, not the breaker, not the
 * global or org kill switch. A kill switch that silences one sender and wakes the other is not a kill switch.
 *
 * "May act" is read from the two facts that survive a switch flip:
 *  · the org's OWN idling setting above `watch` (`confirm` or `act`). The global switch and the org cap are NOT
 *    read: they are kill switches, and flipping one must leave IDLE-TEXTS silent;
 *  · the playbook ever wrote an `acted` or `awaiting_confirm` act step for the org (its steps are append-only
 *    evidence), so a later demotion back to `watch` still finds it handed over.
 * Not `ops_promotions`, which records every mode change but is removed with the promotion ladder (W6).
 * The one window this leaves: a person sets idling above watch and back before the worker acted once. Then
 * nothing was ever sent by the worker, so IDLE-TEXTS resuming is not "a text from both".
 */
export function idleTextsHandedOver(i: { playbookMode: OpsMode | null; everActed: boolean }): boolean {
  return i.everActed || OPS_MODE_RANK[i.playbookMode ?? OPS_DEFAULT_MODE] > OPS_MODE_RANK.watch;
}

/** The text a send would be, or the reason not — the one place the playbook reads the gate's answer. */
export function idlingDecision(f: IdlingFacts): { send: IdleTextKind } | { hold: IdlingHold } {
  // A closed episode never reaches here (`resolved` runs first); a null gate answers as the gate does for a
  // truck no longer idling, so the function is total.
  if (!f.gate) return { hold: "not_idle" };
  return idleTextDecision(f.gate) as { send: IdleTextKind } | { hold: IdlingHold };
}

function gate(f: IdlingFacts): OpsGateResult<IdlingHold> {
  const d = idlingDecision(f);
  return "send" in d ? { act: true } : d;
}

export const idlingPlaybook = definePlaybook<IdlingFacts, IdlingHold>({
  key: "idling",
  label: "Idling",
  version: 1,
  signals: ["idle_episodes"],
  // A stop whose truck has been silent this long is ended `stale` by IDLE-TEXTS (`episodeStep`); the gate's own
  // 2-minute freshness (`stale_position`) is a "not yet" hold inside that.
  facts: [{ key: "position", maxAgeMs: IDLE_EPISODE_STALE_MIN * 60_000, source: "samsara_positions" }],
  holdReasons: IDLING_HOLDS,
  recheckHolds: IDLING_HOLDS.filter((h) => !IDLING_FINAL_HOLDS.includes(h)),
  // IDLE-TEXTS' cadence (D-IT2: "a minute late is the precision asked for").
  holdRecheckMin: 1,
  gate,
  actions: ["messaging.message_driver"],
  // D-ORC21.1: recheck 15 minutes after a text.
  recheckAfterMin: 15,
  // One cycle per text a stop may get (first, second, evening); after the last, a person's turn (D-IT12).
  maxAttempts: IDLE_TEXT_MAX_PER_EPISODE,
  // The ladder is C3's (D-ORC22); the call line stays IDLE-TEXTS' until P2.
  escalation: [],
  // WORKAROUND, labelled (CLAUDE.md "No workarounds"): the playbook's own category is `idling`, which IDLE-TEXTS
  // D-IT12 adds to FOLLOW_UP_CATEGORIES as the call line's first writer (lane C's ORC-C1 left it to that merge).
  // Until it lands, `maintenance` is declared. It is inert in P1, which opens no case; P2 must not open one
  // before the category exists. Removed by: D-IT12's category merge, then version 2 of this declaration.
  caseCategory: "maintenance",
  severityOf: () => "normal",
  weeklyReport: { metrics: ["would_text", "holds_by_reason", "parity_with_idle_texts"] },
  limits: {
    perDriverPerDay: IDLE_TEXT_MAX_PER_DRIVER_DAY,
    // Estimate, labelled: every truck of a ~150-truck fleet at its daily driver cap is 600. A day beyond that is
    // a detector or gate bug, and the engine holds and stops rather than counting on (OWASP ASI08).
    perOrgPerDay: 600,
  },
});
