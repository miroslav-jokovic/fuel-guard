import { Router } from "express";
import { fleetpalComponentSearchQuerySchema, type FleetpalComponentSearchResponse } from "@silvicom/shared";
import { requireAuth, requireOrg, requireSection } from "../../../middleware/auth.js";
import { apiError, asyncHandler } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { readComponentSearch } from "../../fleetpal/index.js";

/**
 * `GET /api/maintenance/fleetpal/components?q=<words>` — the component picker on a 360 repair work order's job line
 * (BOARD YELLOW orders-v 2; lane W builds the picker on Open work orders, W#7 "Needs details").
 *
 * A job line keeps FleetPal's component ID (D-RW10), and FleetPal's job takes nothing else, so a person completing a
 * worker's draft has to find that id by the words they know ("brake chamber"). The words are licensed TMC material
 * (D-FP8), so they are asked of FleetPal on each search and handed straight back: no table, no log line holds them.
 *
 * Gate: `maintenance: view`, as the component labels on a unit's repairs (`labelRepairs`) are read. Searching
 * changes nothing; the act that keeps the chosen id (edit/submit) is behind `maintenance.approve_work_orders` in
 * lane W's router.
 */
export function fleetpalComponentsRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireSection("maintenance", "view"));

  router.get(
    "/",
    asyncHandler(async (req, res) => {
      const parsed = fleetpalComponentSearchQuerySchema.safeParse({ q: req.query.q });
      if (!parsed.success) {
        res.status(400).json(apiError("bad_request", "Type at least two letters of the part's name"));
        return;
      }
      const env = getAppLocals(req).env;
      const orgId = req.auth!.orgId!;
      let found;
      try {
        found = await readComponentSearch(getSupabaseAdmin(env), env, orgId, parsed.data.q);
      } catch (e) {
        // The search words are the person's, not licensed text, but they are left out anyway: the failure is the fact.
        console.warn(`[fleetpal-components] search failed for org ${orgId}: ${e instanceof Error ? e.message : String(e)}`);
        res.status(502).json(apiError("fleetpal_unavailable", "FleetPal did not answer the search. Try again in a minute."));
        return;
      }
      const body: FleetpalComponentSearchResponse = found ? { connected: true, components: found } : { connected: false, components: [] };
      res.json(body);
    }),
  );

  return router;
}
