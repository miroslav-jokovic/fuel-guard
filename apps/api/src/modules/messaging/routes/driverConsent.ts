import { Router, type Request } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { recordOfficeStopSchema, recordVerbalConsentSchema, siteHostOf, type RecordVerbalConsentRequest } from "@silvicom/shared";
import { requireAuth, requireOrg, requireSection } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import type { DriverLineTexter } from "../driverLine.js";
import { driverContactConsentView, recordOfficeStop, recordVerbalConsent, type ScriptOf, type VerbalConsentRefusal } from "../driverVerbalConsent.js";
import { makeConsentLink } from "../driverConsentLinks.js";

/**
 * A driver's consent to texts and to automated calls, on the driver's page (ORC-CN0, Q-ORC45 (a)).
 *
 * Gated on the DISPATCH section: the people who read the script are the ones on the phone with drivers (Q-ORC38's
 * candidate), and the messages the consent permits are dispatch's (`messaging.*_driver` actions require `dispatch`).
 * Reading the standing needs `view`; recording a yes needs `manage`. Mounted at its own prefix, not under
 * `/api/drivers`, so the roster router's own gates never decide it.
 *
 * `carrierName` is handed in (messaging may not import org): the script names the carrier, and the words stored
 * are the words read.
 */
const REFUSALS: Record<VerbalConsentRefusal, [number, string]> = {
  unknown_driver: [404, "That driver does not exist"],
  no_phone: [422, "This driver has no mobile number on file. Add it from the roster first."],
  stopped: [409, "They replied STOP to our texts. Only their own START lifts it — ask them to text START to the number."],
  script_changed: [409, "The script changed while this was open. Reload the page, read the new words, and record again."],
};

export function driverConsentRouter(deps: { texter: DriverLineTexter; carrierName: (admin: SupabaseClient, orgId: string) => Promise<string> }): Router {
  const router = Router();
  router.use(requireAuth, requireOrg);

  const driverIdOf = (req: { params: Record<string, unknown> }): string => String(req.params.driverId ?? "");
  /** The carrier and site the script names: what the page shows and what a grant stores come from this one call. */
  const scriptOf = async (req: Request, admin: SupabaseClient): Promise<ScriptOf> =>
    ({ carrier: await deps.carrierName(admin, req.auth!.orgId!), siteHost: siteHostOf(getAppLocals(req).env.WEB_APP_URL) });

  router.get(
    "/:driverId",
    requireSection("dispatch", "view"),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const view = await driverContactConsentView(admin, req.auth!.orgId!, driverIdOf(req), await scriptOf(req, admin));
      if (!view) {
        res.status(404).json(apiError("not_found", REFUSALS.unknown_driver[1]));
        return;
      }
      res.json(view);
    }),
  );

  router.post(
    "/:driverId/verbal",
    requireSection("dispatch"),
    validateBody(recordVerbalConsentSchema),
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      const orgId = req.auth!.orgId!;
      const r = await recordVerbalConsent(
        admin,
        deps.texter,
        { orgId, actorId: req.auth!.userId, ...(await scriptOf(req, admin)), now: new Date() },
        driverIdOf(req),
        res.locals.body as RecordVerbalConsentRequest,
      );
      if (!r.ok) {
        const [status, message] = REFUSALS[r.reason];
        res.status(status).json(apiError(r.reason, message));
        return;
      }
      res.json(r.view);
    }),
  );
  /**
   * ORC-CN1: a private link to the signed consent form, for the office to hand over (copied, never texted — see
   * driverConsentLinks.ts). Replaces the driver's open link. Same gate as recording a spoken yes.
   */
  router.post(
    "/:driverId/link",
    requireSection("dispatch"),
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const r = await makeConsentLink(
        getSupabaseAdmin(env),
        { orgId: req.auth!.orgId!, actorId: req.auth!.userId, webAppUrl: env.WEB_APP_URL, now: new Date() },
        driverIdOf(req),
      );
      if (!r.ok) {
        const [status, message] = REFUSALS[r.reason];
        res.status(status).json(apiError(r.reason, message));
        return;
      }
      res.setHeader("Cache-Control", "no-store");
      res.json(r.view);
    }),
  );
  /**
   * B4: the driver told a person to stop. Gated on Dispatch VIEW, not manage, on purpose: anybody who can see the
   * driver's consent can record that the driver withdrew it — honouring a stop can never harm the driver, and the
   * FCC's "any reasonable means" is not met if the person who took the call has to find a manager first.
   */
  router.post(
    "/:driverId/stop",
    requireSection("dispatch", "view"),
    validateBody(recordOfficeStopSchema),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const r = await recordOfficeStop(
        admin,
        { orgId: req.auth!.orgId!, actorId: req.auth!.userId, ...(await scriptOf(req, admin)), now: new Date() },
        driverIdOf(req),
        res.locals.body as { texts: boolean; calls: boolean; said: string },
      );
      if (!r.ok) {
        const [status, message] = REFUSALS[r.reason];
        res.status(status).json(apiError(r.reason, message));
        return;
      }
      res.json(r.view);
    }),
  );
  return router;
}
