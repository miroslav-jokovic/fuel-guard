import type { FollowUpSeverity } from "./followUpRules.js";
import type { FollowUpOutcome, FollowUpStatus } from "./followUpContract.js";
import type { OpsRunOutcome, OpsRunState } from "./ops/runState.js";

/**
 * A case's colour — the one word management reads it by (OPERATIONS-ORCHESTRATOR-PLAN D-ORC9, ORC-C2).
 *
 *   GREEN  resolved: closed `fixed`, or the playbook's recheck proved it fixed.
 *   YELLOW waiting: open, and something is in motion — a message out with its recheck pending, a call made,
 *          the unit sent to the shop, the line set aside.
 *   RED    confirmed and unresolved: open, and past its `due_at`, or past its playbook's recheck with the
 *          problem still there, or escalated, or critical (D-ORC12 — "critical" is stored as `urgent`,
 *          D-ORC7, and opens RED immediately).
 *   GRAY   false or not enough data: closed `not_a_problem`, or the run ended `held` on missing/stale facts.
 *
 * ── WHY DERIVED, AND WHY HERE ───────────────────────────────────────────────────────────────────
 * A stored colour goes stale the minute a `due_at` passes with nobody writing the row; the desk, the
 * briefings (lane R) and Ask 360 would then disagree with each other about the same case. So nothing
 * stores it: all three call this function with the case and its run, and an AI figure is a page figure
 * (D-AIN4). Every answer carries its `reason`, so a screen says WHY a case is red, not only that it is.
 *
 * ── THE ORDER THE RULES ARE ASKED IN ────────────────────────────────────────────────────────────
 * 1. A closed case is its outcome: `fixed` GREEN, `not_a_problem` GRAY. A person's close is final.
 * 2. An open case whose run already settled takes the run's word: resolved `fixed` GREEN, resolved
 *    `not_a_problem` GRAY, `held` GRAY (the facts could not confirm it — it is not "confirmed", so it
 *    cannot be RED, D-ORC6).
 * 3. A line a person set aside is YELLOW until its date, whatever else is true: the snooze is a person's
 *    decision ("unit in shop") and outranks a ladder. An urgent warning after the snooze ends it already —
 *    `isSnoozed` (followUpContract.ts) derives that, and its answer is what `snoozed` carries here.
 * 4. RED, by the first reason that holds: escalated, critical, past due, recheck failed.
 * 5. Otherwise YELLOW: open and waiting on someone or something.
 *
 * Pure: the clock is an argument.
 */

export const CASE_COLOURS = ["green", "yellow", "red", "gray"] as const;
export type CaseColour = (typeof CASE_COLOURS)[number];

export const CASE_COLOUR_REASONS = [
  "closed_fixed",
  "recheck_fixed",
  "closed_not_a_problem",
  "run_not_a_problem",
  "held_on_data",
  "snoozed",
  "escalated",
  "critical",
  "past_due",
  "recheck_failed",
  "waiting",
] as const;
export type CaseColourReason = (typeof CASE_COLOUR_REASONS)[number];

/** The colour's name on a screen (plan §1 glossary words, sentence case). */
export const CASE_COLOUR_LABELS: Record<CaseColour, string> = {
  green: "Resolved",
  yellow: "Waiting",
  red: "Unresolved",
  gray: "False or no data",
};

/** Why, in the words a screen and a briefing both use. */
export const CASE_COLOUR_REASON_LABELS: Record<CaseColourReason, string> = {
  closed_fixed: "Closed as fixed",
  recheck_fixed: "The recheck shows it fixed",
  closed_not_a_problem: "Closed as not a problem",
  run_not_a_problem: "The check found no problem",
  held_on_data: "Not enough data to confirm",
  snoozed: "Set aside",
  escalated: "Escalated",
  critical: "Critical",
  past_due: "Past due",
  recheck_failed: "Still there after the recheck",
  waiting: "Waiting",
};

/** What the colour needs to know about the case — the columns, camel-cased as the wire carries them. */
export interface CaseColourCase {
  status: FollowUpStatus;
  outcome: FollowUpOutcome | null;
  severity: FollowUpSeverity;
  /** "Call back at" / the case's deadline (0665). */
  dueAt: string | null;
  /** The ladder's rung, 0 = never escalated (ORC-C1). */
  escalationLevel: number;
  /** `isSnoozed(...)` — aside NOW, already ended by a later urgent warning. */
  snoozed: boolean;
}

/** What it needs to know about the case's playbook run, when a playbook opened or works the case. */
export interface CaseColourRun {
  state: OpsRunState;
  outcome: OpsRunOutcome | null;
  /** When the playbook's recheck is (or was) due; null when the run has no recheck. */
  recheckDueAt: string | null;
  /** What the last recheck saw: true still there, false gone, null not rechecked yet. */
  stillPresent: boolean | null;
}

export interface CaseColourVerdict {
  colour: CaseColour;
  reason: CaseColourReason;
}

const v = (colour: CaseColour, reason: CaseColourReason): CaseColourVerdict => ({ colour, reason });

export function caseColour(c: CaseColourCase, run: CaseColourRun | null, nowMs: number): CaseColourVerdict {
  if (c.status === "closed") return c.outcome === "fixed" ? v("green", "closed_fixed") : v("gray", "closed_not_a_problem");

  if (run?.state === "resolved") return run.outcome === "fixed" ? v("green", "recheck_fixed") : v("gray", "run_not_a_problem");
  if (run?.state === "held") return v("gray", "held_on_data");

  if (c.snoozed) return v("yellow", "snoozed");

  if (c.escalationLevel > 0) return v("red", "escalated");
  if (c.severity === "urgent") return v("red", "critical");
  if (c.dueAt !== null && Date.parse(c.dueAt) <= nowMs) return v("red", "past_due");
  if (run?.recheckDueAt && Date.parse(run.recheckDueAt) <= nowMs && run.stillPresent === true) return v("red", "recheck_failed");

  return v("yellow", "waiting");
}
