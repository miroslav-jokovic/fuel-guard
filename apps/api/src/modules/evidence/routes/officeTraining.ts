import { Router, type Request, type Response } from "express";
import { requireOrg, requireSection } from "../../../middleware/auth.js";
import { apiError, asyncHandler } from "../../../lib/http.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { listOfficeMembers } from "../../org/index.js";

/**
 * GET /api/compliance/office-training — every office person with their CURRENT hazmat training rows
 * (LOAD-WIZARD-PLAN Q-LW6 (b), 0710). Carrier records lists it: the carrier keeps its hazmat employees' training
 * records (§172.704(d)), and a dispatcher approves placards only while theirs is current.
 *
 * Gated on the SAFETY section (`fileSectionFor('user')`): admin, fleet manager and safety manager — the people who
 * file it — and never a dispatcher, whose own approval it decides. One read of the member directory and one of the
 * certifications, both org-scoped (the service role bypasses RLS).
 */
export function officeTrainingRouter(): Router {
  const router = Router();
  router.get(
    "/office-training",
    requireOrg,
    requireSection("safety", "view"),
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const members = await listOfficeMembers(admin, orgId);
      const { data, error } = await admin
        .from("certifications")
        .select("subject_id, training_type, issued_at")
        .eq("org_id", orgId)
        .eq("subject_type", "user")
        .eq("kind", "hazmat_training")
        .is("superseded_by", null);
      if (error) {
        res.status(500).json(apiError("query_failed", "Could not load office training."));
        return;
      }
      const byUser = new Map<string, { training_type: string | null; issued_at: string | null }[]>();
      for (const c of (data ?? []) as { subject_id: string; training_type: string | null; issued_at: string | null }[]) {
        byUser.set(c.subject_id, [...(byUser.get(c.subject_id) ?? []), { training_type: c.training_type, issued_at: c.issued_at }]);
      }
      res.json({ members: members.map((m) => ({ ...m, training: byUser.get(m.userId) ?? [] })) });
    }),
  );
  return router;
}
