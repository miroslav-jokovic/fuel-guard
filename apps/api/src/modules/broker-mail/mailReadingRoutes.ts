import type { Request, Response, Router } from "express";
import { mailReadingRemoveSchema, mailReadingSetSchema, type MailReadingRemove, type MailReadingSet } from "@silvicom/shared";
import { requireSection } from "../../middleware/auth.js";
import { requireSurface } from "../../middleware/requireSurface.js";
import { apiError, asyncHandler, validateBody } from "../../lib/http.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../lib/appLocals.js";
import { writeAudit } from "../../lib/audit.js";
import { removeListedMailbox, setListedMailbox } from "./mailReadingList.js";

/**
 * `/api/broker-mail/list…` (REPAIR-WORKER-PLAN RW-M2, D-RW22), mounted by `brokerMailRouter` behind its auth, org and
 * module gates: Settings › Mail reading's add, change and remove of an ADDED mailbox, the admin's screen's gate
 * (Q-BM9). The database's doors write the list's own audit (`mail_gateway_list_events`); each act is also on the
 * Audit page with its before and after, as every save on this screen is.
 *
 *  · `POST /list` — add a mailbox or change an added one (`mailReadingSetSchema`).
 *  · `POST /list/remove` — take an added mailbox off (`mailReadingRemoveSchema`).
 * A refusal the database states (outside the company's mail domains, an owner who is not an active member) is a
 * 400 with its sentence; no config row is a 409.
 */
export function mountMailReadingRoutes(router: Router): void {
  const gate = [requireSection("settings"), requireSurface("admin.settings.broker-mail")];
  const adminOf = (req: Request) => getSupabaseAdmin(getAppLocals(req).env);
  const refuse = (res: Response, code: string, message: string) =>
    res.status(code === "not_configured" ? 409 : code === "not_found" ? 404 : 400).json(apiError(code, message));

  router.post(
    "/list",
    ...gate,
    validateBody(mailReadingSetSchema),
    asyncHandler(async (req, res) => {
      const orgId = req.auth!.orgId!;
      const next = res.locals.body as MailReadingSet;
      const admin = adminOf(req);
      const r = await setListedMailbox(admin, orgId, req.auth!.userId, next);
      if (!r.ok) { refuse(res, r.code, r.message); return; }
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: r.value.before ? "settings.mail_reading_changed" : "settings.mail_reading_added",
        entity: "mail_gateway_list",
        entityId: next.mailbox,
        meta: { before: r.value.before, after: next },
      });
      res.json(next);
    }),
  );

  router.post(
    "/list/remove",
    ...gate,
    validateBody(mailReadingRemoveSchema),
    asyncHandler(async (req, res) => {
      const orgId = req.auth!.orgId!;
      const { mailbox } = res.locals.body as MailReadingRemove;
      const admin = adminOf(req);
      const r = await removeListedMailbox(admin, orgId, req.auth!.userId, mailbox);
      if (!r.ok) { refuse(res, r.code, r.message); return; }
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "settings.mail_reading_removed",
        entity: "mail_gateway_list",
        entityId: mailbox,
        meta: { before: r.value.before },
      });
      res.json({ mailbox });
    }),
  );
}
