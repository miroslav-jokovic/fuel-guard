import { Router } from "express";
import {
  BRIEFING_ALERT_KEYS,
  BRIEFING_SURFACE,
  briefingRecordSchema,
  isRecordId,
  type BriefingDetail,
  type BriefingList,
  type BriefingRecord,
} from "@silvicom/shared";
import { requireAuth, requireOrg } from "../../../middleware/auth.js";
import { requireSurface } from "../../../middleware/requireSurface.js";
import { apiError, asyncHandler } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { readOwnDeliveries, readOwnDelivery, type OwnDeliveryRow } from "../../messaging/index.js";

/**
 * `GET /api/briefings` and `GET /api/briefings/:id` — the Briefings page (ORC-R1, D-ORC25).
 *
 * The CALLER'S OWN briefings and nothing else: each row is the email the delivery ledger recorded for
 * this person, with the figures and prose they were sent. That is the permission model, not a shortcut —
 * two people shown different figures (one without the dollars, Q-LM-F1) each read back what THEY got, so
 * the page can never show a reader a figure their email did not. Somebody else's row answers 404.
 *
 * Gated on the Briefings screen (`ops.briefings`). Since ORC-W0 (D-ORC57, 2026-12-04) that screen is out of the
 * product and answers to the admin's Automatic checks key, so only admins reach this until W6 deletes it; the
 * email's readers are its alert routing alone (`briefingAlerts.ts`), no longer this screen's grant.
 */

/** The ledger keeps 90 days (0598); a page of the newest is all anybody reads. */
const LIST_LIMIT = 120;

const recordOf = (row: OwnDeliveryRow): BriefingRecord | null => {
  const item = Array.isArray(row.items) ? (row.items[0] as { briefing?: unknown } | undefined) : undefined;
  const parsed = briefingRecordSchema.safeParse(item?.briefing);
  return parsed.success ? parsed.data : null;
};

export function briefingsRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireSurface(BRIEFING_SURFACE));

  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const rows = await readOwnDeliveries(admin, req.auth!.orgId!, req.auth!.userId, BRIEFING_ALERT_KEYS, LIST_LIMIT);
      const body: BriefingList = {
        briefings: rows.flatMap((row) => {
          const record = recordOf(row);
          if (!record) return [];
          return [{ id: row.id, kind: record.kind, title: row.title, periodLabel: record.period.label, status: row.status, sentAt: row.sent_at, createdAt: row.created_at }];
        }),
      };
      res.json(body);
    }),
  );

  router.get(
    "/:id",
    asyncHandler(async (req, res) => {
      const id = String(req.params.id);
      if (!isRecordId(id)) {
        res.status(404).json(apiError("not_found", "That briefing does not exist."));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const row = await readOwnDelivery(admin, req.auth!.orgId!, req.auth!.userId, BRIEFING_ALERT_KEYS, id);
      const record = row ? recordOf(row) : null;
      if (!row || !record) {
        res.status(404).json(apiError("not_found", "That briefing does not exist."));
        return;
      }
      const body: BriefingDetail = { id: row.id, status: row.status, sentAt: row.sent_at, createdAt: row.created_at, record };
      res.json(body);
    }),
  );

  return router;
}
