import type { NextFunction, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { HAZMAT_REVIEW_ROLES, type UserRole } from "@silvicom/shared";
import { apiError } from "../../lib/http.js";
import { getAppLocals } from "../../lib/appLocals.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { placardApproverFor } from "../loads/index.js";
import { officeTrainingGaps } from "./officeTraining.js";

/**
 * Who may approve (clear) or send back (reject) a hazmat record (LOAD-WIZARD-PLAN Q-LW1 → D-LW15, owner 2026-12-03).
 *
 * HazmatGuard's D6 — "dispatchers create loads, they do NOT clear them" — stays the rule for every record the office
 * makes: there the dispatcher is the record's author, and the author does not attest their own work. A record
 * proposed from a DRIVER's scanned BOL (`source_read_id`, W6b) has no office author: the driver's paper and the
 * engine made it. For that record, and for a reviewer's correction of it (`supersedes_load_id` one step back), the
 * owner ruled the approver is the dispatcher of the truck, driver and load — `placardApproverFor`, read at request
 * time. The separation of duties holds: the person approving is not the one who wrote the lines.
 *
 * The HazmatGuard reviewers (`HAZMAT_REVIEW_ROLES`) keep approving everything, so they are the dispatcher's backup
 * and D-LW8's escalation. A "person chosen in Settings" (the ruling's later half) replaces `placardApproverFor`'s
 * answer, not this gate. The dispatcher who approves placards is doing hazmat-employee work (§172.704): Q-LW6 (b),
 * ruled 2026-12-03, refuses them without current training on file (`officeTrainingGaps`). Reviewers still rest on
 * the clear's Subpart H attestation.
 */
export type ApprovalDecision =
  | { allowed: true }
  | { allowed: false; why: "not_approver" }
  /** The load's dispatcher, without current hazmat training on file (Q-LW6 (b)): the types still missing. */
  | { allowed: false; why: "untrained"; missing: string[] };

export async function hazmatApprovalDecision(
  admin: SupabaseClient, orgId: string, userId: string, role: UserRole | null | undefined, hazmatLoadId: string,
): Promise<ApprovalDecision> {
  if (role && HAZMAT_REVIEW_ROLES.includes(role)) return { allowed: true };
  const { data, error } = await admin
    .from("hazmat_loads").select("source_read_id, supersedes_load_id, load_id").eq("org_id", orgId).eq("id", hazmatLoadId).maybeSingle();
  if (error) throw new Error(`hazmat_loads: ${error.message}`);
  const row = data as { source_read_id: string | null; supersedes_load_id: string | null; load_id: string | null } | null;
  if (!row?.load_id) return { allowed: false, why: "not_approver" };
  let fromScan = row.source_read_id != null;
  if (!fromScan && row.supersedes_load_id) {
    const { data: prev, error: pErr } = await admin
      .from("hazmat_loads").select("source_read_id").eq("org_id", orgId).eq("id", row.supersedes_load_id).maybeSingle();
    if (pErr) throw new Error(`hazmat_loads: ${pErr.message}`);
    fromScan = (prev as { source_read_id: string | null } | null)?.source_read_id != null;
  }
  if (!fromScan || (await placardApproverFor(admin, orgId, row.load_id)) !== userId) return { allowed: false, why: "not_approver" };
  // Q-LW6 (b), owner 2026-12-03: the dispatcher's own word (the clear's attestation) is no longer enough — 360 holds
  // their training record, and approves nothing for a dispatcher whose §172.704 training is not current.
  const missing = await officeTrainingGaps(admin, orgId, userId);
  return missing.length === 0 ? { allowed: true } : { allowed: false, why: "untrained", missing };
}

export async function mayApproveHazmatRecord(
  admin: SupabaseClient, orgId: string, userId: string, role: UserRole | null | undefined, hazmatLoadId: string,
): Promise<boolean> {
  return (await hazmatApprovalDecision(admin, orgId, userId, role, hazmatLoadId)).allowed;
}

/** "general_awareness" → "general awareness"; joined for the refusal and the screen. */
export const trainingTypesLine = (types: readonly string[]): string => types.map((t) => t.replace(/_/g, " ")).join(", ");

/** Route gate for review + clear: a reviewer, or the trained dispatcher who approves this scan-proposed record. */
export async function requireHazmatApprover(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const auth = req.auth!;
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const admin = getSupabaseAdmin(getAppLocals(req).env);
    const decision = await hazmatApprovalDecision(admin, auth.orgId!, auth.userId, auth.role as UserRole | null, id ?? "");
    if (decision.allowed) { next(); return; }
    res.status(403).json(decision.why === "untrained"
      ? apiError("training_required", `Your hazmat training on file is not current (${trainingTypesLine(decision.missing)}). A safety manager can approve, or file your training first.`)
      : apiError("forbidden", "Only a hazmat reviewer, or the dispatcher of this load for placards proposed from the driver's BOL, can approve this."));
  } catch (e) {
    next(e);
  }
}
