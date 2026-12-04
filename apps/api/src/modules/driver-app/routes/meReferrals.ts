import { Router } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { driverReferralRequestSchema, type DriverReferralRequest } from "@silvicom/shared";
import { requireOrg, requireRole } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { acceptDriverReferral, phoneLookupFor, type ConfiguredRecipients } from "../../recruiting/index.js";
import { resolveDriverId } from "../dutySessions.js";

/**
 * "Refer a driver" (DRIVER-APP-ENTERPRISE-PLAN DF-19, S8h): `POST /api/me/referrals`. Its own file because `me.ts` is
 * near its line budget. Who hears a new lead is an ads setting that recruiting may not read (D-AD17), so the caller
 * hands the reader in from the composition root, as the careers page's router is handed it (`app.ts`).
 *
 * The audit names the lead, never the person: a referred name and number are somebody else's details, and the audit
 * log is read far more widely than the lead queue.
 */
export function meReferralsRouter(deps: { recipientsFor: (admin: SupabaseClient) => ConfiguredRecipients }): Router {
  const router = Router();
  router.post(
    "/referrals",
    requireOrg,
    requireRole("driver"),
    validateBody(driverReferralRequestSchema),
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      const body = res.locals.body as DriverReferralRequest;
      const r = await acceptDriverReferral(admin, deps.recipientsFor(admin), phoneLookupFor(env), orgId, driverId, body, new Date());
      if (r.stored === "new") {
        await writeAudit(admin, {
          orgId, actorId: req.auth!.userId, action: "recruitment.lead_referred",
          entity: "recruiting_leads", entityId: r.leadId, meta: { channel: "referral", source: "driver_app" },
        });
      }
      res.status(r.stored === "new" ? 201 : 200).json({ status: r.stored === "new" ? "recorded" : "replayed" });
    }),
  );
  return router;
}
