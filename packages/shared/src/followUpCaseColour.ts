import type { FollowUpSeverity } from "./followUpRules.js";
import type { FollowUpOutcome, FollowUpStatus } from "./followUpContract.js";
import type { OpsRunOutcome, OpsRunState } from "./ops/runState.js";
import { OPS_WORKER_ESCALATED } from "./ops/worker.js";
import { isNeedsCallHold } from "./followUpNeedsCall.js";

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
 * ── A HELD RUN IS GRAY ONLY ON THE DATA (ORC-C3, coordinator ruling 2026-12-03, "the plan as written") ──
 * The runner ends a run `held` for more than missing data (modules/ops/runner.ts, ORC-K3). Each reason is its
 * colour by what it means, never one GRAY for all — an exhausted run read "False or no data" on the desk,
 * the opposite of what it is (orchestrator-log/2026-12-03-ORC-K4a.md, lane C finding):
 *   · `stale_fact …` / `missing_fact …` — the facts could not confirm it: GRAY `held_on_data` (D-ORC6).
 *   · `attempts_exhausted` — the playbook did all it may and the problem is still there: RED, and the
 *     ladder's first rung is due at once (followUpEscalation.ts).
 *   · `worker_escalated` — an AI worker's `decide: escalate` handed the problem to a person (ORC-W1, `OPS_WORKER_ESCALATED`):
 *     RED with its own reason, and the first rung due at once, exactly as `attempts_exhausted` (handed to lane C in
 *     orchestrator-log 2026-12-04-orc-w1-turn.md; ORC-C5). Its own reason, not `attempts_exhausted`'s: the worker
 *     chose to ask, it did not run out, and the desk says which.
 *   · a consent hold (`opted_out`, `no_consent` — `FOLLOW_UP_NEEDS_CALL_RUN_HOLDS`): the check
 *     cannot text this driver and can do nothing more, so a person must call: RED `needs_call` (D-ORC56, D-ORC92;
 *     ORC-C5b). Its ladder keeps its own clock: the plan escalates a driver without consent "only when escalated"
 *     (§8 ORC-I3), so this pulls no rung forward. Not GRAY: the problem is confirmed, only the channel is missing.
 *   · `driver_limit` / `org_limit` — D-ORC11's limits stopped it acting: RED, a person must act instead.
 *   · `no_executor` — the system is waiting on itself (a capability with no sender yet): YELLOW.
 *   · any other hold — a playbook's own final hold, or none recorded — says nothing about the data, so the
 *     case's own rules below decide, as for a case with no run.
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
 *    `not_a_problem` GRAY, `held` on stale or missing facts GRAY (the facts could not confirm it — it is not
 *    "confirmed", so it cannot be RED, D-ORC6).
 * 3. A line a person set aside is YELLOW until its date, whatever else is true: the snooze is a person's
 *    decision ("unit in shop") and outranks a ladder. An urgent warning after the snooze ends it already —
 *    `isSnoozed` (followUpContract.ts) derives that, and its answer is what `snoozed` carries here.
 * 4. A run held for any other named reason takes that reason's colour (the block above): it is the most
 *    specific thing known, so an exhausted run that then took a rung still reads "ran out of attempts".
 * 5. RED, by the first reason that holds: escalated, critical, past due, recheck failed.
 * 6. Otherwise YELLOW: open and waiting on someone or something.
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
  "attempts_exhausted",
  "worker_escalated",
  "needs_call",
  "limit_reached",
  "no_executor",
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
  attempts_exhausted: "The automatic check ran out of attempts",
  worker_escalated: "The automatic check handed it to a person",
  needs_call: "The driver can't be texted: a person needs to call",
  limit_reached: "The automatic check reached its daily limit",
  no_executor: "Waiting: nothing can send this yet",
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
  /**
   * Why it ended `held`, `failed` or `cancelled` (`attempts_exhausted`, `stale_fact: position`, …), as the
   * runner wrote it (`OpsCaseRun.reason`, ORC-K4a). Absent or null: no reason recorded.
   */
  reason?: string | null;
}

/** What a `held` run's reason means for the colour; null = the case's own rules decide (see the header). */
export function heldRunVerdict(reason: string | null | undefined): CaseColourVerdict | null {
  const r = reason ?? "";
  if (r.startsWith("stale_fact") || r.startsWith("missing_fact")) return v("gray", "held_on_data");
  if (r === "attempts_exhausted") return v("red", "attempts_exhausted");
  if (r === OPS_WORKER_ESCALATED) return v("red", "worker_escalated");
  if (isNeedsCallHold(r)) return v("red", "needs_call");
  if (r === "driver_limit" || r === "org_limit") return v("red", "limit_reached");
  if (r === "no_executor") return v("yellow", "no_executor");
  return null;
}

export interface CaseColourVerdict {
  colour: CaseColour;
  reason: CaseColourReason;
}

const v = (colour: CaseColour, reason: CaseColourReason): CaseColourVerdict => ({ colour, reason });


export function caseColour(c: CaseColourCase, run: CaseColourRun | null, nowMs: number): CaseColourVerdict {
  if (c.status === "closed") return c.outcome === "fixed" ? v("green", "closed_fixed") : v("gray", "closed_not_a_problem");

  if (run?.state === "resolved") return run.outcome === "fixed" ? v("green", "recheck_fixed") : v("gray", "run_not_a_problem");
  const held = run?.state === "held" ? heldRunVerdict(run.reason) : null;
  if (held?.colour === "gray") return held;

  if (c.snoozed) return v("yellow", "snoozed");

  if (held) return held;

  if (c.escalationLevel > 0) return v("red", "escalated");
  if (c.severity === "urgent") return v("red", "critical");
  if (c.dueAt !== null && Date.parse(c.dueAt) <= nowMs) return v("red", "past_due");
  if (run?.recheckDueAt && Date.parse(run.recheckDueAt) <= nowMs && run.stillPresent === true) return v("red", "recheck_failed");

  return v("yellow", "waiting");
}
