import { Router, type Request } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { DRIVER_CONSENT_SECTIONS, driverConsentBulkScopeSchema, recordEmploymentAttestationSchema, recordOfficeStopSchema, recordVerbalConsentSchema, siteHostOf, type DriverConsentBulkScope, type RecordEmploymentAttestationRequest, type RecordVerbalConsentRequest } from "@silvicom/shared";
import { requireAdminOnly, requireAnySection, requireAuth, requireOrg } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import type { DriverLineTexter } from "../driverLine.js";
import { driverContactConsentView, recordOfficeStop, recordVerbalConsent, type ScriptOf, type VerbalConsentRefusal } from "../driverVerbalConsent.js";
import { makeConsentLink } from "../driverConsentLinks.js";
import { driverConsentRoster } from "../driverConsentRoster.js";
import { planAttestation, recordAttestation } from "../driverConsentAttestation.js";
import { consentFormStateOf, emailConsentForm, planConsentFormBulk, sendConsentFormBulk, type FormSendCtx } from "../driverConsentFormSend.js";

/**
 * A driver's consent to texts and to automated calls, on the driver's page (ORC-CN0, Q-ORC45 (a)).
 *
 * ⚠ ORC-CN4 (owner 2026-12-06): the gate is now Dispatch OR Safety (`DRIVER_CONSENT_SECTIONS`, `consentGate`) —
 * Safety follows up on unsigned forms beside the dispatchers. The paragraph below is the CN0 reasoning it widens.
 *
 * Gated on the DISPATCH section: the people who read the script are the ones on the phone with drivers (Q-ORC38's
 * candidate), and the messages the consent permits are dispatch's (`messaging.*_driver` actions require `dispatch`).
 * Reading the standing needs `view`; recording a yes needs `manage`. Mounted at its own prefix, not under
 * `/api/drivers`, so the roster router's own gates never decide it.
 *
 * `carrierName` is handed in (messaging may not import org): the script names the carrier, and the words stored
 * are the words read.
 */
/** Any one of the consent sections at `level` — one list in shared, read by the web's buttons too (ORC-CN4). */
const consentGate = (level: "view" | "manage") => requireAnySection(...DRIVER_CONSENT_SECTIONS.map((s) => [s, level] as [(typeof DRIVER_CONSENT_SECTIONS)[number], typeof level]));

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

  /** ORC-CN1b: what an email from Send needs, with the carrier the email names. */
  const sendCtx = async (req: Request, admin: SupabaseClient): Promise<FormSendCtx> => ({
    orgId: req.auth!.orgId!, actorId: req.auth!.userId, carrier: await deps.carrierName(admin, req.auth!.orgId!),
    webAppUrl: getAppLocals(req).env.WEB_APP_URL, now: new Date(),
  });

  // ── ORC-CN1b/CN1c, the bulk send from the driver list. Before `/:driverId`, so `forms` is never read as a driver id.
  // POST for the plan too: a selection is up to DRIVER_CONSENT_SELECT_MAX ids, which never go in a URL (the 16 KB
  // `.in()` URL took the follow-ups desk down, 12-03). The scope is every unsigned driver, or the ticked ones.
  /** Who "Send consent form" would email, and who it would skip — the count the office sees before sending. */
  router.post(
    "/forms/plan",
    consentGate("manage"),
    validateBody(driverConsentBulkScopeSchema),
    asyncHandler(async (req, res) => {
      res.json(await planConsentFormBulk(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!, new Date(), req.body as DriverConsentBulkScope));
    }),
  );
  /** Email the scope's drivers who have not signed and hold no live emailed link. The plan is re-read here. */
  router.post(
    "/forms/send",
    consentGate("manage"),
    validateBody(driverConsentBulkScopeSchema),
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      res.json(await sendConsentFormBulk(admin, env, await sendCtx(req, admin), req.body as DriverConsentBulkScope));
    }),
  );

  // ── D-ORC121: the owner records the consent company drivers (W-2) already gave. Admin-only by name: it is a
  // statement made for the carrier. POST for the plan, as the form's: it is re-read on record, and the record carries
  // the ids the owner saw, never a scope, so the attestation covers exactly the drivers on the owner's screen.
  router.post(
    "/attest/plan",
    requireAdminOnly("drivers.consent-attestation"),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      res.json(await planAttestation(admin, req.auth!.orgId!, await deps.carrierName(admin, req.auth!.orgId!)));
    }),
  );
  router.post(
    "/attest",
    requireAdminOnly("drivers.consent-attestation"),
    validateBody(recordEmploymentAttestationSchema),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const r = await recordAttestation(
        admin, deps.texter,
        { orgId, actorId: req.auth!.userId, carrier: await deps.carrierName(admin, orgId), now: new Date() },
        res.locals.body as RecordEmploymentAttestationRequest,
      );
      if (!r.ok) {
        res.status(409).json(apiError("words_changed", "The words changed while this was open. Close it, read the new words, and record again."));
        return;
      }
      res.json(r.result);
    }),
  );

  /**
   * ORC-CN4: every driver's consent at once, for the Drivers list's Consent column, filter and sort — the follow-up
   * list Dispatch and Safety call from. Registered before `/:driverId`, which would otherwise read "roster" as an id.
   */
  router.get(
    "/roster",
    consentGate("view"),
    asyncHandler(async (req, res) => {
      res.json(await driverConsentRoster(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!, new Date()));
    }),
  );

  router.get(
    "/:driverId",
    consentGate("view"),
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const view = await driverContactConsentView(admin, req.auth!.orgId!, driverIdOf(req), await scriptOf(req, admin));
      if (!view) {
        res.status(404).json(apiError("not_found", REFUSALS.unknown_driver[1]));
        return;
      }
      res.json({ ...view, form: (await consentFormStateOf(admin, req.auth!.orgId!, driverIdOf(req), new Date())) ?? undefined });
    }),
  );

  router.post(
    "/:driverId/verbal",
    consentGate("manage"),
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
    consentGate("manage"),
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
   * ORC-CN1b: email the driver a new link to the form (D-ORC80). Replaces the link they hold. Email only — see
   * driverConsentFormSend.ts — so a driver with no email on the roster is refused with the way round it.
   */
  router.post(
    "/:driverId/send",
    consentGate("manage"),
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      const r = await emailConsentForm(admin, env, await sendCtx(req, admin), driverIdOf(req));
      if (r.ok) {
        res.json(r.state);
        return;
      }
      if (r.reason === "send_failed") {
        res.status(502).json(apiError("send_failed", `The email was not sent: ${r.detail} Send again, or copy the link.`));
        return;
      }
      if (r.reason === "email_cut_off") {
        res.status(422).json(apiError("email_cut_off", `${r.detail} Correct the email under Contact & identifiers on this page, then send.`));
        return;
      }
      if (r.reason === "no_email") {
        res.status(422).json(apiError("no_email", "This driver has no email on file. Add it on the roster, or use Get form link and hand it over."));
        return;
      }
      const [status, message] = REFUSALS[r.reason];
      res.status(status).json(apiError(r.reason, message));
    }),
  );
  /**
   * B4: the driver told a person to stop. Gated on consent VIEW (Dispatch or Safety), not manage, on purpose: anybody who can see the
   * driver's consent can record that the driver withdrew it — honouring a stop can never harm the driver, and the
   * FCC's "any reasonable means" is not met if the person who took the call has to find a manager first.
   */
  router.post(
    "/:driverId/stop",
    consentGate("view"),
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
