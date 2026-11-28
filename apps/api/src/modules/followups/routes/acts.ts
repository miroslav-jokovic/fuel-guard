import { Router } from "express";
import { z } from "zod";
import {
  FOLLOW_UP_CATEGORIES,
  followUpBulkActionRequestSchema,
  type FollowUpAssignees,
  type FollowUpBulkActionRequest,
} from "@silvicom/shared";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { listOfficeMembers } from "../../org/index.js";
import { deskAccess } from "../access.js";
import { actOn, assignableIds } from "../acts.js";
import { readFollowUpsByIds } from "../lines.js";

/**
 * `/api/follow-ups` — the bulk door and the people a line can be given to (WARNING-DESK-V2-PLAN B2):
 *
 *  · `POST /actions` — one act on up to 200 lines, all or none (D-WD26: one call covers a driver's lines;
 *    D-WD30: the bulk bar). Each line must be one the caller can see, and act on, or nothing is asked.
 *  · `GET /assignees?category=` — who holds the screen that shows lines of that category (D-WD22). It is
 *    asked only by someone who may act on that category.
 *
 * Mounted by `followUpsRouter`, behind its auth and section gate.
 */

export function memberNames(members: readonly { userId: string; fullName: string | null; email: string | null }[]): Map<string, string> {
  return new Map(members.map((m) => [m.userId, m.fullName || m.email || "A colleague"]));
}

export function followUpActsRouter(): Router {
  const router = Router();
  const adminOf = (req: Parameters<typeof getAppLocals>[0]) => getSupabaseAdmin(getAppLocals(req).env);

  router.get(
    "/assignees",
    asyncHandler(async (req, res) => {
      const category = z.enum(FOLLOW_UP_CATEGORIES).safeParse(req.query.category);
      if (!category.success) {
        res.status(400).json(apiError("bad_request", "Say which category the line is in."));
        return;
      }
      const access = await deskAccess(req);
      if (!access.actsOn.includes(category.data)) {
        res.status(403).json(apiError("forbidden", "You cannot give these follow-ups to anybody."));
        return;
      }
      const orgId = req.auth!.orgId!;
      const admin = adminOf(req);
      const [ids, members] = await Promise.all([assignableIds(admin, orgId, category.data), listOfficeMembers(admin, orgId)]);
      const names = memberNames(members);
      const body: FollowUpAssignees = {
        people: [...ids].filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id)! })).sort((a, b) => a.name.localeCompare(b.name)),
      };
      res.json(body);
    }),
  );

  router.post(
    "/actions",
    validateBody(followUpBulkActionRequestSchema),
    asyncHandler(async (req, res) => {
      const body = res.locals.body as FollowUpBulkActionRequest;
      if ((body.action === "closed_fixed" || body.action === "closed_not_a_problem") && !body.outcomeCode) {
        res.status(422).json(apiError("outcome_required", "Choose what was done."));
        return;
      }
      const access = await deskAccess(req);
      const orgId = req.auth!.orgId!;
      const admin = adminOf(req);
      const rows = await readFollowUpsByIds(admin, orgId, body.items.map((i) => i.id));
      const byId = new Map(rows.map((r) => [r.id, r]));
      // Every line must be one the caller can see — a line of another org or a hidden category answers as
      // missing, the same as one line does — and every line one they may act on. One refusal stops all.
      for (const item of body.items) {
        const row = byId.get(item.id);
        if (!row || !access.categories.includes(row.category)) {
          res.status(404).json(apiError("not_found", "One of these follow-ups does not exist."));
          return;
        }
        if (!access.actsOn.includes(row.category)) {
          res.status(403).json(apiError("forbidden", "You can read some of these follow-ups but not change them."));
          return;
        }
      }
      const versions = new Map(body.items.map((i) => [i.id, i.version]));
      const result = await actOn(admin, orgId, req.auth!.userId, rows.map((r) => ({ ...r, version: versions.get(r.id)! })), body);
      if (!result.ok) {
        res.status(result.status).json(apiError(result.code, result.message));
        return;
      }
      res.json(result.data);
    }),
  );

  return router;
}
