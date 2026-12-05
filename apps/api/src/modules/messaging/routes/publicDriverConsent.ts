import { Router, type Request, type Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { signDriverConsentSchema, type SignDriverConsentRequest } from "@silvicom/shared";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { consentFormView, isConsentFormRefusal, signConsentLink, type ConsentFormRefusal } from "../driverConsentLinks.js";

/**
 * `/api/public/driver-consent/:token` — the driver's signed consent form (ORC-CN1, D-ORC80). PUBLIC by design: the
 * token is the credential (144 random bits, only its hash kept) and opens one driver's form, nothing more. Mounted
 * under app.ts's own rate limit. `Cache-Control: no-store`: a driver's name and number have no business in a
 * shared cache at a truck stop. The signer's IP and browser are kept with each grant (the ESIGN Act's record).
 */
const send = (res: Response, r: ConsentFormRefusal) => res.status(r.status).json(apiError(r.code, r.message));
const adminOf = (req: Request) => getSupabaseAdmin(getAppLocals(req).env);
const tokenOf = (req: Request) => String(req.params.token ?? "");

export function publicDriverConsentRouter(deps: { carrierName: (admin: SupabaseClient, orgId: string) => Promise<string> }): Router {
  const router = Router();

  router.get("/:token", asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const out = await consentFormView(adminOf(req), tokenOf(req), deps.carrierName, new Date());
    if (isConsentFormRefusal(out)) return void send(res, out);
    res.json(out);
  }));

  router.post("/:token/sign", validateBody(signDriverConsentSchema), asyncHandler(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    // Where it was signed from is part of the signature: never a made-up address when Express has none.
    const ip = req.ip ?? req.socket.remoteAddress;
    if (!ip) return void res.status(400).json(apiError("no_address", "We could not record where this was signed from. Try again."));
    const out = await signConsentLink(
      adminOf(req), tokenOf(req), res.locals.body as SignDriverConsentRequest,
      { ip, userAgent: req.get("user-agent") ?? null },
      deps.carrierName, new Date(),
    );
    if (isConsentFormRefusal(out)) return void send(res, out);
    res.json(out);
  }));

  return router;
}
