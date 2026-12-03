import type { UserRole } from "./constants.js";
import type { FollowUpSeverity } from "./followUpRules.js";
import type { AlertMember, AlertRelationTargets } from "./alertRouting.js";
import { caseColour, type CaseColourCase, type CaseColourRun, type CaseColourVerdict } from "./followUpCaseColour.js";
import type { OpsEscalationRung } from "./ops/playbookContract.js";

/**
 * The escalation ladder, as a step a case takes (OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, Q-ORC8, Q-ORC12;
 * ORC-C3). Pure: the clock, the case, its run and the ladder are arguments; the effects — the rung written
 * through `act_on_follow_up_as_policy` (0695) and the alert — are `modules/followups/escalation.ts`'s.
 *
 * ── WHAT A RUNG IS ─────────────────────────────────────────────────────────────────────────────────
 * A playbook declares `escalation: [{ afterMin, toRole }, …]` (playbookContract.ts, D-ORC20), rising in
 * `afterMin`. The owner sets the minutes per rung on `/settings/operations` (Q-ORC8), stored as
 * `ops_playbook_settings.escalation_minutes` (0691, null = the declaration). The ROLES are never the
 * owner's to type: the declaration names them and the section × role matrix decides who holds them.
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
 * 5. One exception to the clock: a run held `attempts_exhausted` pulls the FIRST rung forward — due at once.
 *    The playbook did all it may and the problem is still there (ORC-K3 hands that held run to this step);
 *    waiting out rung 1's minutes would only delay the person who must act now. Only rung 1: the run stays
 *    held, so pulling every rung forward would ring the whole ladder in as many minutes. Later rungs keep
 *    their minutes from the first signal.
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

export interface LadderInForce {
  rungs: OpsEscalationRung[];
  /**
   * True when the owner saved minutes that cannot be a ladder (not whole, not ≥ 1, not rising) and the
   * declaration was used instead. The caller says so in the log: a setting that silently does nothing is
   * how an owner learns not to trust the page.
   */
  ownerMinutesRefused: boolean;
}

/**
 * The declared rungs with the owner's minutes over them, rung by rung (Q-ORC8). An owner list shorter than
 * the ladder sets the first rungs; a longer one cannot add a rung, because a rung without a declared role
 * has nobody to go to. A result that does not rise is refused whole, never half-applied.
 */
export function ladderInForce(declared: readonly OpsEscalationRung[], ownerMinutes: readonly number[] | null | undefined): LadderInForce {
  const asDeclared = { rungs: declared.map((r) => ({ ...r })), ownerMinutesRefused: false };
  if (!ownerMinutes || ownerMinutes.length === 0) return asDeclared;
  const rungs = declared.map((r, i) => ({ afterMin: ownerMinutes[i] ?? r.afterMin, toRole: r.toRole }));
  const ok = rungs.every((r, i) => Number.isInteger(r.afterMin) && r.afterMin >= 1 && (i === 0 || r.afterMin > rungs[i - 1]!.afterMin));
  return ok ? { rungs, ownerMinutesRefused: false } : { ...asDeclared, ownerMinutesRefused: true };
}

/** What the ladder needs to know about the case: its colour's inputs, and when the problem was first seen. */
export interface LadderCase extends CaseColourCase {
  firstAt: string;
}

export type LadderNotYet = "closed" | "snoozed" | "settled" | "top_of_ladder" | "not_due";

export type LadderStep =
  | {
      take: true;
      /** The level the case moves to: 1 for the first rung. */
      level: number;
      toRole: UserRole;
      afterMin: number;
      /** The case's colour once the rung is taken; the alert rings only when it is RED (D-ORC22). */
      colourAfter: CaseColourVerdict;
      ring: boolean;
    }
  | { take: false; why: LadderNotYet };

export function nextRung(c: LadderCase, run: CaseColourRun | null, ladder: readonly OpsEscalationRung[], nowMs: number): LadderStep {
  if (c.status === "closed") return { take: false, why: "closed" };
  if (c.snoozed) return { take: false, why: "snoozed" };
  const now = caseColour(c, run, nowMs);
  if (now.colour === "green" || now.colour === "gray") return { take: false, why: "settled" };
  const level = c.escalationLevel + 1;
  const rung = ladder[level - 1];
  if (!rung) return { take: false, why: "top_of_ladder" };
  const exhausted = level === 1 && run?.state === "held" && run.reason === "attempts_exhausted";
  if (!exhausted && nowMs - Date.parse(c.firstAt) < rung.afterMin * 60_000) return { take: false, why: "not_due" };
  const colourAfter = caseColour({ ...c, escalationLevel: level }, run, nowMs);
  return { take: true, level, toRole: rung.toRole, afterMin: rung.afterMin, colourAfter, ring: colourAfter.colour === "red" };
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
