import { callerCanManage, type SectionClaim } from "../auth.js";
import type { UserRole } from "../constants.js";
import type { FollowUpCategory } from "../followUpRules.js";
import { opsReviewSection } from "./reviews.js";

/**
 * Who may confirm or reject an action a playbook run holds in `awaiting_confirm` (OPERATIONS-ORCHESTRATOR-PLAN
 * Q-ORC23, ruled 2026-12-03; orchestrator-log 2026-12-03-rulings-q16-q23.md): the people who MANAGE the section
 * of the desk that lists the case, plus admins — derived, never a role list, the same shape as Q-ORC13's
 * reviewers (`opsReviewSection`, D-ORC31, D-ORC41).
 *
 * ── WHY NOT THE CAPABILITY'S `sectionRequired` ANY MORE ──────────────────────────────────────────────
 * ORC-K4b gated a decision by the ACTION's `sectionRequired` (D-ORC13). Idling's held text is
 * `messaging.message_driver`, a dispatch capability, so the maintenance managers whose desk lists the idling
 * case could read it and not decide it, and a dispatcher who never sees that desk could. The ruling moves the
 * decision to the people who own the case: confirming one message is operations on that desk.
 *
 * ── ONE CATEGORY, ONE ANSWER ──────────────────────────────────────────────────────────────────────────
 * The API asks with the playbook's declared `caseCategory` (the run names its playbook); the desk asks with the
 * case's own category. They are one fact: every case a playbook opens is opened with its `caseCategory`
 * (runnerRails.ts `openEngineCase`, the playbook's own `followups.open_case`).
 *
 * ── ADMINS ─────────────────────────────────────────────────────────────────────────────────────────────
 * "Plus admins" is the matrix's own answer: `admin` is an uneditable role holding `manage` on every section
 * (SECTION_ACCESS, UNEDITABLE_ROLES), so `callerCanManage` already says yes. Not short-circuited on the role,
 * because an admin's NARROWED API token must stay capped (D-API18) — `isAdmin` alone would lift that cap.
 *
 * ── THE PREPARER NEVER APPROVES THEIR OWN ─────────────────────────────────────────────────────────────
 * An action's `principal` names who prepared it (`policy:<playbook>` today, `user:<uuid>` for a person's).
 * A person never decides an action prepared in their own name, exactly as nobody grades their own
 * confirmation (Q-ORC13, 0703). 0701 `ops_confirm_action` keeps K4b's other half: a second-approver action
 * needs two DIFFERENT people.
 *
 * Promotion, the pilot and holdout lists, limits and the kill switch are NOT this answer: they stay the admin's
 * (`ops.playbooks`, Q-ORC7) — changing how far a check may act is policy, not operations.
 */
export interface HeldActionCaller {
  role: UserRole | null;
  /** The caller's per-member section claim (`req.auth.sections`, the session's `sections`). */
  sections: SectionClaim | null;
  userId: string | null;
}

export interface HeldAction {
  /** The category of the case it works — the playbook's `caseCategory`. */
  caseCategory: FollowUpCategory;
  /** Who prepared it: `policy:<key>` or `user:<uuid>`; null when unknown. */
  principal: string | null;
}

/** The section whose managers decide a held action: the section of the desk that lists its case. */
export const heldActionSection = opsReviewSection;

/** May this caller confirm or reject this held action? */
export function canDecideHeldAction(caller: HeldActionCaller, action: HeldAction): boolean {
  if (caller.userId && action.principal === `user:${caller.userId}`) return false;
  return callerCanManage(caller.role, heldActionSection(action.caseCategory), caller.sections);
}
