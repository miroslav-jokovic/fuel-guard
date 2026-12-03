import { Router, type NextFunction, type Request, type Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { V1_RESOURCES, v1ListQuerySchema, type V1ListQuery } from "@silvicom/shared";
import { requireAuth, requireOrg, requireSection } from "../middleware/auth.js";
import { apiError, asyncHandler } from "../lib/http.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { getAppLocals } from "../lib/appLocals.js";
import { decodeV1Cursor, type V1Page } from "../lib/v1Paging.js";
import { listDriversV1, listTrailersV1, listTrucksV1 } from "../modules/roster/index.js";
import { listLoadStopsV1, listLoadsV1 } from "../modules/loads/index.js";
import { listFuelTransactionsV1 } from "../modules/fuel/index.js";
import { requireModule } from "../middleware/requireModule.js";
import { v1Idempotency } from "../middleware/v1Idempotency.js";

/**
 * The Stable tier, `/v1` (INTEGRATION-API-PLAN D-API12–14, API-4a).
 *
 * ── WHAT THIS ROUTER ADDS, AND WHAT IT DOES NOT ──────────────────────────────────────────────────
 * It adds a SHAPE: the routes in `V1_RESOURCES`, each a cursor-paged list in one envelope, and an
 * error body that carries the request id. It adds no permission and no business rule (D-API13):
 *  - `requireAuth` is the same one `/api` uses, so an `s360_` token resolves to its member's or
 *    system principal's AuthContext, with its scope grid, its IP allow-list and its per-token limit;
 *    a browser session is accepted too (the same caller may read the same data either way);
 *  - each route is gated by `requireSection(<resource's section>, "view")` — the section the web page
 *    for that data checks — so a token whose grid does not tick it gets 403 here as on `/api`; and by
 *    `requireModule(<module>)` first where the page's router has one (loads: `dispatch`);
 *  - the rows come from the owning module's read (`listDriversV1` in roster), which org-filters.
 *
 * ── ONE CATALOGUE ────────────────────────────────────────────────────────────────────────────────
 * Routes are mounted FROM `V1_RESOURCES`, and `LISTS` is typed by its paths, so a resource added to the
 * catalogue without a read fails to compile, and a read cannot be served that the published spec
 * (generated from the same catalogue) does not describe. `v1.test.ts` walks the real app to hold that.
 */

type V1List = (admin: SupabaseClient, orgId: string, page: V1ListQuery) => Promise<V1Page<unknown>>;

const LISTS: { [P in (typeof V1_RESOURCES)[number]["path"]]: V1List } = {
  "/drivers": listDriversV1,
  "/trucks": listTrucksV1,
  "/trailers": listTrailersV1,
  "/loads": listLoadsV1,
  "/load-stops": listLoadStopsV1,
  "/fuel-transactions": listFuelTransactionsV1,
};

/**
 * Every error body under `/v1` gets `error.request_id` (the v1 error envelope, `v1ErrorSchema`),
 * including the ones written by middleware this router does not own (`requireAuth`'s 401, the
 * token limiter's 429, `errorResponder`'s 500) — they all reach the client through `res.json`.
 */
function stampRequestId(req: Request, res: Response, next: NextFunction): void {
  const json = res.json.bind(res);
  res.json = (body: unknown) => {
    const err = (body as { error?: unknown } | null)?.error;
    if (err && typeof err === "object" && !("request_id" in err)) {
      return json({ ...(body as object), error: { ...err, request_id: req.requestId ?? null } });
    }
    return json(body);
  };
  res.setHeader("Cache-Control", "no-store");
  next();
}

export function v1Router(): Router {
  const router = Router();
  router.use(stampRequestId, requireAuth, requireOrg, v1Idempotency);

  for (const resource of V1_RESOURCES) {
    const list = LISTS[resource.path];
    // The carrier's module switch first, where the page's own router has one (dispatch), then the section.
    const gates = "module" in resource ? [requireModule(resource.module), requireSection(resource.section, "view")] : [requireSection(resource.section, "view")];
    router.get(
      resource.path,
      ...gates,
      asyncHandler(async (req, res) => {
        const q = v1ListQuerySchema.safeParse(req.query);
        if (!q.success) {
          const issue = q.error.issues[0];
          res.status(400).json(apiError("invalid_request", `${issue?.path.join(".") || "query"}: ${issue?.message ?? "invalid"}`));
          return;
        }
        // Before the database is touched: a cursor we did not write is the caller's mistake, not ours.
        if (q.data.cursor !== undefined && !decodeV1Cursor(q.data.cursor)) {
          res.status(400).json(apiError("invalid_request", "cursor: not one this API returned"));
          return;
        }
        const page = await list(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!, q.data);
        if (!page.ok) {
          if (page.code === "invalid_cursor") res.status(400).json(apiError("invalid_request", `cursor: ${page.message}`));
          else res.status(500).json(apiError("db_error", "Could not read this list"));
          return;
        }
        res.json({ data: page.data, next_cursor: page.next_cursor });
      }),
    );
  }

  // An unknown /v1 path answers in the v1 envelope, never the SPA's HTML or Express's text 404.
  router.use((_req, res) => {
    res.status(404).json(apiError("not_found", "No such /v1 resource. The reference lists every path."));
  });
  return router;
}
