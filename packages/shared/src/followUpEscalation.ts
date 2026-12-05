import type { UserRole } from "./constants.js";
import type { FollowUpSeverity } from "./followUpRules.js";
import type { AlertMember, AlertRelationTargets } from "./alertRouting.js";
import { caseColour, type CaseColourCase, type CaseColourRun, type CaseColourVerdict } from "./followUpCaseColour.js";
import type { OpsEscalationRung } from "./ops/playbookContract.js";
import { OPS_WORKER_ESCALATED } from "./ops/worker.js";

/**
 * The escalation ladder, as a step a case takes (OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, Q-ORC8, Q-ORC12;
 * ORC-C3). Pure: the clock, the case, its run and the ladder are arguments; the effects — the rung written
 * through `act_on_follow_up_as_policy` (0695) and the alert — are `modules/followups/escalation.ts`'s.
 *
 * ── WHAT A RUNG IS ─────────────────────────────────────────────────────────────────────────────────
 * A playbook declares `escalation: [{ afterMin, toRole }, …]` (playbookContract.ts, D-ORC20), rising in
 * `afterMin`. The owner sets the minutes per rung on `/settings/operations` (Q-ORC8), stored as
 * `ops_playbook_settings.escalation_minutes` (0691, null = the declaration). The ROLES are never the
 * owner's to type: the declaration names them and the section × role matrix decides who holds them. The
 * ladder in force is lane K's `effectiveEscalation` (ops/escalation.ts) — the same function the settings
 * route refuses minutes with — so this file takes the rungs as an argument and never lays minutes itself.
 *
 * ── THE RULES, IN THE ORDER THEY ARE ASKED ─────────────────────────────────────────────────────────
 * 1. Only an open case climbs. A closed case is history.
 * 2. Not a case a person set aside (D-ORC10: a snooze is a person's decision; 0695's door refuses it too).
 * 3. Not a case whose run already settled: the recheck proved it fixed (GREEN) or the facts could not
 *    confirm it (GRAY). Escalating either would ring somebody about a problem the engine itself says is
 *    gone or unproven. The colour is the ONE function the desk shows (`caseColour`, D-ORC9), so the ladder
 *    and the screen cannot disagree about whether the case is still a problem.
 * 4. The next rung is ONE above the case's level. The clock is the case's `firstAt` — when the problem was
 *    first seen — so "30 minutes" means 30 minutes of a problem, not 30 minutes since the last rung. A tick
 *    that was missed catches up one rung per tick; each rung is still taken, recorded and rung ONCE (the
 *    door makes a replayed rung a no-op, 0695), so nobody on rung 2 is skipped because rung 3 is also due.
 * 5. One exception to the clock: a run held `attempts_exhausted` — or `worker_escalated`, an AI worker's
 *    `decide: escalate` (ORC-C5, the W1 hand-over) — pulls the FIRST rung forward — due at once.
 *    The playbook did all it may and the problem is still there (ORC-K3 hands that held run to this step);
 *    waiting out rung 1's minutes would only delay the person who must act now. Only rung 1: the run stays
 *    held, so pulling every rung forward would ring the whole ladder in as many minutes. Later rungs keep
 *    their minutes from the first signal.
 * 5b. Q-ORC21 (ruled 2026-12-03): a rung whose TEXT reached nobody — every person the routes asked to text has
 *    no confirmed number — pulls the NEXT rung forward too (`pullForward`). The sender has already told those
 *    people by push and email instead (`sendAlerts`' `textFallback`), so the rung never passes in silence, and
 *    the ladder climbs to people who may be reachable rather than waiting out minutes on people who are not.
 * 5c. D-ORC117 (coordinator ruling, 2026-12-05): a playbook that knows the case's own person (idling: the
 *    truck's own dispatcher, `idlingEscalationTarget`) takes its FIRST rung in two steps (`ownerFirst`). The
 *    `owner` rung tells that person only, at the first rung's minutes. The `widen` rung tells the first rung's
 *    role the same number of minutes AFTER the owner was told (`escalatedAt`, not `firstAt`), unless a person
 *    acted on the case since. Then it is taken without a ring, so later rungs still climb on their own clock.
 *    With no own person to tell (none, no 360 login, or not signed in for `FOLLOW_UP_OWNER_SIGNED_IN_DAYS`) the
 *    owner rung rings nobody, and the role is told at once through the 5b pull.
 * 6. After the rung the case is RED by its own colour (`escalationLevel > 0` → `escalated`, D-ORC9). The
 *    alert rings only when it is: `ring` carries that answer, asked of the same function, rather than
 *    assumed — a future colour rule that outranks `escalated` must silence the ring, not be bypassed by it.
 */

/** The rule key a playbook's cases carry: `play:<playbook key>` (cases.ts, `PlaybookSignal.ruleKey`). */
export const FOLLOW_UP_PLAYBOOK_RULE_PREFIX = "play:";
export const playbookRuleKey = (playbookKey: string): string => `${FOLLOW_UP_PLAYBOOK_RULE_PREFIX}${playbookKey}`;
/** The playbook behind a case, from its rule key; null for a rule line (a Samsara rule has no ladder). */
export function playbookOfRuleKey(ruleKey: string): string | null {
  if (!ruleKey.startsWith(FOLLOW_UP_PLAYBOOK_RULE_PREFIX)) return null;
  const key = ruleKey.slice(FOLLOW_UP_PLAYBOOK_RULE_PREFIX.length);
  return /^[a-z][a-z0-9_]{1,40}$/.test(key) ? key : null;
}

/** What the ladder needs to know about the case: its colour's inputs, and when the problem was first seen. */
export interface LadderCase extends CaseColourCase {
  firstAt: string;
  /** When its last rung was taken (`follow_ups.escalated_at`); the `widen` rung's clock (rule 5c). */
  escalatedAt?: string | null;
  /** A person acted on the case since its last rung (a `follow_up_actions` row with an actor, 0695's own test). */
  actedSinceRung?: boolean;
}

/**
 * Who a rung tells (rule 5c). `role`: the rung's role, as D-ORC22 always did. `owner`: the case's own person
 * only. `widen`: the role, once the owner has had the rung's minutes and nobody acted.
 */
export type LadderAudience = "role" | "owner" | "widen";
export interface LadderRung extends OpsEscalationRung {
  audience?: LadderAudience;
}

/**
 * D-ORC117: how long a person's 360 login may go without a sign-in and still be the one an escalation goes to
 * first. Past it, the role is told at once. Read from the sign-in record Supabase keeps (`last_sign_in_at`).
 * Measured 2026-12-05: for every linked dispatcher it agrees within a day with the device record (0620).
 */
export const FOLLOW_UP_OWNER_SIGNED_IN_DAYS = 14;

/**
 * D-ORC117: a ladder whose first rung goes to the case's own person first. The first rung becomes the `owner`
 * rung and, behind it, the `widen` rung to the same role with the same minutes. Every later rung keeps its own.
 * The owner's minutes per rung (Q-ORC8) still set the first rung's minutes: both steps read them.
 */
export function ownerFirst(rungs: readonly OpsEscalationRung[]): LadderRung[] {
  const [first, ...rest] = rungs;
  return first ? [{ ...first, audience: "owner" }, { ...first, audience: "widen" }, ...rest] : [];
}

export type LadderNotYet = "closed" | "snoozed" | "settled" | "top_of_ladder" | "not_due";

export type LadderStep =
  | {
      take: true;
      /** The level the case moves to: 1 for the first rung. */
      level: number;
      toRole: UserRole;
      afterMin: number;
      /** Who it tells (rule 5c). */
      audience: LadderAudience;
      /** A `widen` rung a person already answered: taken, rung to nobody (rule 5c). */
      answered: boolean;
      /** The case's colour once the rung is taken; the alert rings only when it is RED (D-ORC22). */
      colourAfter: CaseColourVerdict;
      ring: boolean;
    }
  | { take: false; why: LadderNotYet };

export function nextRung(
  c: LadderCase,
  run: CaseColourRun | null,
  ladder: readonly LadderRung[],
  nowMs: number,
  /** Rule 5b: the rung just taken texted nobody, so this one is due now. */
  opts: { pullForward?: boolean } = {},
): LadderStep {
  if (c.status === "closed") return { take: false, why: "closed" };
  if (c.snoozed) return { take: false, why: "snoozed" };
  const now = caseColour(c, run, nowMs);
  if (now.colour === "green" || now.colour === "gray") return { take: false, why: "settled" };
  const level = c.escalationLevel + 1;
  const rung = ladder[level - 1];
  if (!rung) return { take: false, why: "top_of_ladder" };
  const audience = rung.audience ?? "role";
  const exhausted = level === 1 && run?.state === "held" && (run.reason === "attempts_exhausted" || run.reason === OPS_WORKER_ESCALATED);
  // Rule 5c: the widening's clock starts when the owner was told, never at first sight — a run that pulled the owner
  // rung forward would otherwise widen in the same minute.
  const since = audience === "widen" && c.escalatedAt ? Date.parse(c.escalatedAt) : Date.parse(c.firstAt);
  if (!exhausted && !opts.pullForward && nowMs - since < rung.afterMin * 60_000) return { take: false, why: "not_due" };
  const answered = audience === "widen" && !opts.pullForward && c.actedSinceRung === true;
  const colourAfter = caseColour({ ...c, escalationLevel: level }, run, nowMs);
  return { take: true, level, toRole: rung.toRole, afterMin: rung.afterMin, audience, answered, colourAfter, ring: colourAfter.colour === "red" && !answered };
}

/**
 * Q-ORC12 (ruled "derived"): the critical-safety on-call list is the safety managers and the admins. A
 * role list, written once, because it IS the ruling — who among them is reached is still the matrix's and
 * the carrier's answer (`resolveAlertRecipients` drops anyone who cannot open the desk).
 */
export const FOLLOW_UP_ON_CALL_ROLES: readonly UserRole[] = ["safety_manager", "admin"];

/**
 * Who the two relations of the `follow_up_urgent` alert name for one rung (followUpAlerts.ts): the active
 * members holding the rung's role, and — only for a critical case (`urgent`, D-ORC7/D-ORC12) — the on-call
 * roles. Whether each may receive it, and on which channels, is the one resolver's work; this only answers
 * "which people does this event concern".
 */
export function escalationRelations(toRole: UserRole, severity: FollowUpSeverity, members: readonly Pick<AlertMember, "userId" | "role">[]): AlertRelationTargets {
  const holding = (roles: readonly UserRole[]) => members.filter((m) => roles.includes(m.role)).map((m) => m.userId);
  return {
    escalation_role: holding([toRole]),
    on_call: severity === "urgent" ? holding(FOLLOW_UP_ON_CALL_ROLES) : null,
  };
}

/** The dedupe key of one rung's alert: a rung rings each person once, whichever process ticks. */
export const escalationDedupeKey = (caseId: string, level: number): string => `follow_up:${caseId}:rung:${level}`;
