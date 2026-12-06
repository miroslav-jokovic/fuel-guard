import { Router, type NextFunction, type Request, type Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  V1_ACTIONS,
  V1_RESOURCES,
  isRecordId,
  toV1LoadDispatch,
  v1ActionRoute,
  v1ChangeColumn,
  v1ListQuerySchema,
  type V1ChangeColumn,
  type V1ListQuery,
} from "@silvicom/shared";
import { requireAuth, requireOrg, requireSection } from "../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../lib/http.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { getAppLocals } from "../lib/appLocals.js";
import { decodeV1Cursor, type V1One, type V1Page } from "../lib/v1Paging.js";
import { getDriverV1, getTrailerV1, getTruckV1, listDriversV1, listTrailersV1, listTrucksV1 } from "../modules/roster/index.js";
import {
  getLoadDispatchV1,
  getLoadStopV1,
  getLoadV1,
  listLoadDispatchesV1,
  listLoadStopsV1,
  listLoadsV1,
  sendLoadToDriver,
} from "../modules/loads/index.js";
import { getFuelTransactionV1, listFuelTransactionsV1 } from "../modules/fuel/index.js";
import type { Env } from "../env.js";
import { requireModule } from "../middleware/requireModule.js";
import { v1Idempotency } from "../middleware/v1Idempotency.js";

/**
 * The Stable tier, `/v1` (INTEGRATION-API-PLAN D-API12–14, API-4a).
 *
 * ── WHAT THIS ROUTER ADDS, AND WHAT IT DOES NOT ──────────────────────────────────────────────────
 * It adds a SHAPE: the routes in `V1_RESOURCES`, each a cursor-paged list plus one row by id, the
 * writes in `V1_ACTIONS` (API-5w), and an error body that carries the request id. It adds no permission and no business rule (D-API13):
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

/** `column` is the catalogue's `changedAt` (`updated_at` unless the table is append-only), passed in so the order is read from one place. */
type V1List = (admin: SupabaseClient, orgId: string, page: V1ListQuery, column: V1ChangeColumn) => Promise<V1Page<unknown>>;
type V1Get = (admin: SupabaseClient, orgId: string, id: string) => Promise<V1One<unknown>>;

const LISTS: { [P in (typeof V1_RESOURCES)[number]["path"]]: V1List } = {
  "/drivers": listDriversV1,
  "/trucks": listTrucksV1,
  "/trailers": listTrailersV1,
  "/loads": listLoadsV1,
  "/load-stops": listLoadStopsV1,
  "/load-dispatches": listLoadDispatchesV1,
  "/fuel-transactions": listFuelTransactionsV1,
};

/** One row by id, through the same row rule as its list (API-5w). Typed by path, like `LISTS`. */
const GETS: { [P in (typeof V1_RESOURCES)[number]["path"]]: V1Get } = {
  "/drivers": getDriverV1,
  "/trucks": getTruckV1,
  "/trailers": getTrailerV1,
  "/loads": getLoadV1,
  "/load-stops": getLoadStopV1,
  "/load-dispatches": getLoadDispatchV1,
  "/fuel-transactions": getFuelTransactionV1,
};

/**
 * The writes (API-5w), keyed by operation id and typed by `V1_ACTIONS`, so an action in the catalogue
 * without a handler fails to compile. Each calls the SAME module function the office page's route calls
 * (D-API13), audit included, and answers in the `/v1` spelling. A refusal keeps the module's own code.
 */
type ActionCtx = { admin: SupabaseClient; env: Env; orgId: string; actorId: string; id: string; body: unknown };
type ActionOutcome = { ok: true; data: unknown } | { ok: false; status: number; code: string; message: string };
const ACTIONS: { [O in (typeof V1_ACTIONS)[number]["operationId"]]: (c: ActionCtx) => Promise<ActionOutcome> } = {
  dispatchLoad: async ({ admin, env, orgId, actorId, id, body }) => {
    const { driver_id } = body as { driver_id: string };
    const r = await sendLoadToDriver(admin, env, orgId, actorId, id, driver_id);
    return r.ok ? { ok: true, data: toV1LoadDispatch(r.data) } : r;
  },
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
  router.use(stampRequestId, requireAuth, requireOrg);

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
        const page = await list(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!, q.data, v1ChangeColumn(resource));
        if (!page.ok) {
          if (page.code === "invalid_cursor") res.status(400).json(apiError("invalid_request", `cursor: ${page.message}`));
          else res.status(500).json(apiError("db_error", "Could not read this list"));
          return;
        }
        res.json({ data: page.data, next_cursor: page.next_cursor });
      }),
    );
  }

  // One row by id. After every list route, so `/loads/:id` never shadows a list path.
  for (const resource of V1_RESOURCES) {
    const get = GETS[resource.path];
    const gates = "module" in resource ? [requireModule(resource.module), requireSection(resource.section, "view")] : [requireSection(resource.section, "view")];
    router.get(
      `${resource.path}/:id`,
      ...gates,
      asyncHandler(async (req, res) => {
        const id = String(req.params.id);
        // A malformed id is simply not a row here; asking Postgres would only produce a cast error.
        if (!isRecordId(id)) {
          res.status(404).json(apiError("not_found", "No such row in this carrier."));
          return;
        }
        const one = await get(getSupabaseAdmin(getAppLocals(req).env), req.auth!.orgId!, id);
        if (!one.ok) {
          res.status(500).json(apiError("db_error", "Could not read this row"));
          return;
        }
        if (one.row === null) {
          res.status(404).json(apiError("not_found", "No such row in this carrier."));
          return;
        }
        res.json(one.row);
      }),
    );
  }

  // The writes: the module switch, then the section at manage (the level the page's route checks), THEN
  // the Idempotency-Key store, then the body. The store sat on the whole router until the first write
  // arrived (API-4i); there it ran before the section gate, so a token without access claimed a key and
  // spent a database round trip before its 403. Reads never touched it.
  for (const action of V1_ACTIONS) {
    const run = ACTIONS[action.operationId];
    const gates = [...("module" in action ? [requireModule(action.module)] : []), requireSection(action.section)];
    router.post(
      v1ActionRoute(action),
      ...gates,
      v1Idempotency,
      validateBody(action.request),
      asyncHandler(async (req, res) => {
        const id = String(req.params.id);
        if (!isRecordId(id)) {
          res.status(404).json(apiError("not_found", "No such row in this carrier."));
          return;
        }
        const { env } = getAppLocals(req);
        const out = await run({ admin: getSupabaseAdmin(env), env, orgId: req.auth!.orgId!, actorId: req.auth!.userId, id, body: res.locals.body });
        if (!out.ok) {
          res.status(out.status).json(apiError(out.code, out.message));
          return;
        }
        res.status(action.status).json(out.data);
      }),
    );
  }

  // An unknown /v1 path answers in the v1 envelope, never the SPA's HTML or Express's text 404.
  router.use((_req, res) => {
    res.status(404).json(apiError("not_found", "No such /v1 resource. The reference lists every path."));
  });
  return router;
}
