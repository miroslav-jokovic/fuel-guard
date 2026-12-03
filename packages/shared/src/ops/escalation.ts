import type { OpsEscalationRung } from "./playbookContract.js";

/**
 * A playbook's escalation ladder as it applies to one org (OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, Q-ORC8,
 * ORC-K4a).
 *
 * Two facts make one ladder, and each has one home:
 * - the RUNGS and who each one goes to are the playbook's declaration (`PlaybookContract.escalation`,
 *   D-ORC20): `toRole` is a role, and the people are derived from the section × role matrix (D-ORC22);
 * - the MINUTES per rung are the owner's, per org, on `/settings/operations` (Q-ORC8), stored as
 *   `ops_playbook_settings.escalation_minutes` (0691); null means the declaration's own minutes.
 *
 * So the owner never restates the roles and the playbook never hard-codes the org's patience. This is the
 * one place the two meet: the escalation step (lane C, ORC-C3) reads it, and the settings route (ORC-K4b)
 * refuses with `escalationMinutesProblem` the same minutes this function would refuse to apply.
 */

export type EscalationMinutesProblem = "rung_count" | "not_whole_minutes" | "not_rising";

/**
 * Why these minutes cannot be laid over this ladder, or null when they can. One minute value per declared
 * rung, each a whole number of minutes ≥ 1, each later than the one before — the same rules
 * `definePlaybook` holds the declaration to, so an owner's ladder is never one a playbook could not declare.
 */
export function escalationMinutesProblem(declared: readonly OpsEscalationRung[], minutes: readonly number[]): EscalationMinutesProblem | null {
  if (minutes.length !== declared.length) return "rung_count";
  if (!minutes.every((m) => Number.isInteger(m) && m >= 1)) return "not_whole_minutes";
  for (let i = 1; i < minutes.length; i++) if (minutes[i]! <= minutes[i - 1]!) return "not_rising";
  return null;
}

export interface EffectiveEscalation {
  rungs: OpsEscalationRung[];
  /** `owner` when the org's minutes apply; `declared` when the playbook's own do. */
  source: "owner" | "declared";
  /**
   * Set when the org HAS minutes but they no longer fit the ladder — the playbook's new version added or
   * removed a rung after the owner set them. The declared ladder applies (an escalation is never skipped
   * for a stale setting), and the settings page shows the owner that their minutes need setting again.
   */
  ignored: EscalationMinutesProblem | null;
}

/** The ladder that applies: the declared rungs, with the owner's minutes when they fit them. Pure. */
export function effectiveEscalation(declared: readonly OpsEscalationRung[], minutes: readonly number[] | null): EffectiveEscalation {
  const own = declared.map((r) => ({ ...r }));
  if (minutes === null) return { rungs: own, source: "declared", ignored: null };
  const problem = escalationMinutesProblem(declared, minutes);
  if (problem) return { rungs: own, source: "declared", ignored: problem };
  return { rungs: declared.map((r, i) => ({ afterMin: minutes[i]!, toRole: r.toRole })), source: "owner", ignored: null };
}
