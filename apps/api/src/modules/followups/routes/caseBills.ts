import { Router, type Request, type Response } from "express";
import { recordId } from "@silvicom/shared";
import { apiError, asyncHandler } from "../../../lib/http.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { readCaseBillFile } from "../../fleetpal/index.js";
import type { FollowUpRow } from "../lines.js";

/**
 * One bill's file from a `play:repair_bills` case's drawer (lane B audit B#3, migration 0770): the drawer lists every
 * bill handed to the case (`readCaseBills`, in the case's detail) and each line opens its PDF or photo here.
 *
 * The caller must SEE the case (`visibleFollowUp`, the drawer's own check — a case they cannot see answers 404), and
 * the bill must be on THAT case of THEIR org (`readCaseBillFile` filters org, case and bill), so a visible case id never
 * opens another case's bill. The bytes are checked against their SHA-256 on the way out and served inline, never
 * cached: a shop's bill names trucks and money.
 */
type VisibleFollowUp = (req: Request, res: Response) => Promise<{ row: FollowUpRow } | null>;

const billId = recordId();

/** A file name safe inside a quoted Content-Disposition: printable ASCII, no quotes or backslashes. */
function headerFileName(name: string | null | undefined): string {
  const safe = (name ?? "").replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_").trim();
  return safe.length > 0 ? safe.slice(0, 120) : "repair-bill";
}

export function followUpCaseBillsRouter(visibleFollowUp: VisibleFollowUp): Router {
  const router = Router();
  const adminOf = (req: Request) => getSupabaseAdmin(getAppLocals(req).env);
  router.get(
    "/:id/bills/:billId/file",
    asyncHandler(async (req, res) => {
      const found = await visibleFollowUp(req, res);
      if (!found) return;
      const bill = billId.safeParse(req.params.billId);
      if (!bill.success) {
        res.status(404).json(apiError("not_found", "That bill is not on this follow-up."));
        return;
      }
      const file = await readCaseBillFile(adminOf(req), req.auth!.orgId!, found.row.id, bill.data);
      if (!file.ok) {
        if (file.code === "not_found") res.status(404).json(apiError("not_found", "That bill is not on this follow-up."));
        else throw new Error(`case bill file: ${file.error}`);
        return;
      }
      res.setHeader("Content-Type", file.mime);
      res.setHeader("Content-Disposition", `inline; filename="${headerFileName(file.fileName)}"`);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.send(file.bytes);
    }),
  );
  return router;
}
