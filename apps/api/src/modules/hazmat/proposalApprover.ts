import type { NextFunction, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { HAZMAT_REVIEW_ROLES, type UserRole } from "@silvicom/shared";
import { apiError } from "../../lib/http.js";
import { getAppLocals } from "../../lib/appLocals.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { placardApproverFor } from "../loads/index.js";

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
 * answer, not this gate. The clear still attests Subpart H training (`HAZMAT_ATTESTATION_TEXT`): the dispatcher who
 * approves placards is doing hazmat-employee work (§172.704), which is Q-LW6.
 */
export async function mayApproveHazmatRecord(
  admin: SupabaseClient, orgId: string, userId: string, role: UserRole | null | undefined, hazmatLoadId: string,
): Promise<boolean> {
  if (role && HAZMAT_REVIEW_ROLES.includes(role)) return true;
  const { data, error } = await admin
    .from("hazmat_loads").select("source_read_id, supersedes_load_id, load_id").eq("org_id", orgId).eq("id", hazmatLoadId).maybeSingle();
  if (error) throw new Error(`hazmat_loads: ${error.message}`);
  const row = data as { source_read_id: string | null; supersedes_load_id: string | null; load_id: string | null } | null;
  if (!row?.load_id) return false;
  let fromScan = row.source_read_id != null;
  if (!fromScan && row.supersedes_load_id) {
    const { data: prev, error: pErr } = await admin
      .from("hazmat_loads").select("source_read_id").eq("org_id", orgId).eq("id", row.supersedes_load_id).maybeSingle();
    if (pErr) throw new Error(`hazmat_loads: ${pErr.message}`);
    fromScan = (prev as { source_read_id: string | null } | null)?.source_read_id != null;
  }
  if (!fromScan) return false;
  return (await placardApproverFor(admin, orgId, row.load_id)) === userId;
}

/** Route gate for review + clear: a reviewer, or the dispatcher who approves this scan-proposed record. */
export async function requireHazmatApprover(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const auth = req.auth!;
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const admin = getSupabaseAdmin(getAppLocals(req).env);
    if (await mayApproveHazmatRecord(admin, auth.orgId!, auth.userId, auth.role as UserRole | null, id ?? "")) { next(); return; }
    res.status(403).json(apiError("forbidden", "Only a hazmat reviewer, or the dispatcher of this load for placards proposed from the driver's BOL, can approve this."));
  } catch (e) {
    next(e);
  }
}
