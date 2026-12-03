import { Router, type Request, type Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  hazmatCreateLoadRequestSchema,
  hazmatRegisterDocumentRequestSchema,
  type HazmatCreateLoadRequest,
  type HazmatRegisterDocumentRequest,
} from "@silvicom/shared";
import { requireAuth, requireRole, requireOrg } from "../../../middleware/auth.js";
import { requireModule } from "../../../middleware/requireModule.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { resolveDriverId } from "../../driver-app/index.js";
import {
  createLoad,
  registerDocument,
  getLoad,
  listRuns,
  transitionLoad,
  type ServiceError,
} from "../hazmatLoads.js";
import { dispatchJob } from "../../../queue/dispatch.js";
import { beginCaptureRead } from "../captureRead.js";
import { startManualAnalysis } from "../hazmatAnalysis.js";
import { placardPhotoFacts } from "../placardPhotoFacts.js";

const isServiceError = (v: unknown): v is ServiceError =>
  typeof v === "object" && v !== null && "code" in v && "error" in v;

const httpFor = (code: string): number =>
  code === "not_found" ? 404 :
  code === "not_editable" || code === "illegal_transition" || code === "too_many_pages" ? 409 :
  code === "sign_failed" || code === "insert_failed" || code === "update_failed" || code === "query_failed" ? 500 :
  400;

/**
 * Driver-facing HazmatGuard capture surface (M6). A driver CAPTURES and SUBMITS a BOL; a driver never
 * clears or attests (that stays with review roles on `/api/hazmat/*` — HazmatGuard PLAN line 381).
 *
 * Identity is resolved from the verified JWT; the driver may only touch loads THEY created. Ownership is
 * enforced here in code (`created_by === caller`) because this router uses the service-role client;
 * 0092's `hazmat_loads_driver_scope` / `hazmat_documents_driver_insert` RLS is the same rule at the other
 * door (belt-and-braces). Module entitlement is gated exactly like the manager surface.
 */
export function meHazmatRouter(): Router {
  const router = Router();
  router.use(requireAuth, requireOrg, requireModule("hazmatguard"), requireRole("driver"));

  const orgOf = (req: Request): string => req.auth!.orgId!;
  const userOf = (req: Request): string => req.auth!.userId;
  const param = (req: Request, name: string): string => {
    const v = req.params[name];
    return Array.isArray(v) ? (v[0] ?? "") : (v ?? "");
  };
  const fail = (res: Response, e: ServiceError): void => {
    res.status(httpFor(e.code)).json(apiError(e.code, e.error));
  };

  /** The load exists in this org AND was created by this driver — else null (treated as not-found). */
  const ownLoad = async (
    admin: SupabaseClient,
    orgId: string,
    userId: string,
    loadId: string,
  ): Promise<{ driverId: string | null } | null> => {
    const { data } = await admin
      .from("hazmat_loads")
      .select("id, created_by, driver_id")
      .eq("org_id", orgId)
      .eq("id", loadId)
      .maybeSingle();
    if (!data) return null;
    const row = data as { created_by: string | null; driver_id: string | null };
    if (row.created_by !== userId) return null;
    return { driverId: row.driver_id };
  };

  // POST /api/me/hazmat/loads — open a capture (minimal draft; driver_id forced to the caller).
  router.post(
    "/loads",
    validateBody(hazmatCreateLoadRequestSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const body = res.locals.body as HazmatCreateLoadRequest;
      const driverId = await resolveDriverId(admin, orgOf(req), userOf(req));
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      // A driver only ever creates their OWN load — force driver_id to the resolved roster id.
      const result = await createLoad(admin, orgOf(req), userOf(req), { ...body, driverId });
      if (isServiceError(result)) {
        fail(res, result);
        return;
      }
      await writeAudit(admin, {
        orgId: orgOf(req),
        actorId: userOf(req),
        action: "hazmat.load_created",
        entity: "hazmat_loads",
        entityId: result.id,
        meta: { via: "driver_capture" },
      });
      res.status(201).json({ id: result.id });
    }),
  );

  // POST /api/me/hazmat/loads/:id/documents — register a captured page; returns a signed upload URL.
  router.post(
    "/loads/:id/documents",
    validateBody(hazmatRegisterDocumentRequestSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const own = await ownLoad(admin, orgOf(req), userOf(req), param(req, "id"));
      if (!own) {
        res.status(404).json(apiError("not_found", "Load not found."));
        return;
      }
      const body = res.locals.body as HazmatRegisterDocumentRequest;
      const result = await registerDocument(admin, orgOf(req), userOf(req), param(req, "id"), body);
      if (isServiceError(result)) {
        fail(res, result);
        return;
      }
      res.status(201).json(result);
    }),
  );

  // POST /api/me/hazmat/loads/:id/submit — submit + analyze in one driver action; returns runId (202).
  router.post(
    "/loads/:id/submit",
    asyncHandler(async (req: Request, res: Response) => {
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      const loadId = param(req, "id");
      const own = await ownLoad(admin, orgOf(req), userOf(req), loadId);
      if (!own) {
        res.status(404).json(apiError("not_found", "Load not found."));
        return;
      }
      const transition = await transitionLoad(admin, orgOf(req), loadId, "submit");
      if (isServiceError(transition)) {
        // Idempotent replay: a load already submitted/analyzed on a prior (re-drained) call must not
        // 409 the outbox into a dead-letter — return the latest run instead (no re-analyze).
        if (transition.code === "illegal_transition") {
          const runs = await listRuns(admin, orgOf(req), loadId);
          const latest = !isServiceError(runs) && runs.rows[0] ? (runs.rows[0] as { id: string }).id : null;
          res.status(200).json({ runId: latest, idempotent: true });
          return;
        }
        fail(res, transition);
        return;
      }
      // W5 (LOAD-WIZARD-PLAN D-LW1): a check with BOL pages is read by the document reader — the one pipeline every
      // driver document goes through — and settled for a person once the read ends (`settleCaptureRead`). The
      // reader's own gate (HazmatGuard, `extractionEnabled`, the monthly budget) decides whether a model is called;
      // a closed gate fails the read, which holds the record unclearable rather than guessing. No pages: manual (H4).
      const { count } = await admin
        .from("hazmat_documents")
        .select("id", { count: "exact", head: true })
        .eq("org_id", orgOf(req))
        .eq("load_id", loadId)
        .eq("kind", "bol");
      const usePhoto = (count ?? 0) > 0;
      let runId: string | null = null;
      if (usePhoto) {
        await beginCaptureRead(admin, orgOf(req), loadId);
        await dispatchJob(admin, env, "hazmat_capture_read", {
          orgId: orgOf(req), payload: { hazmatLoadId: loadId, requestedBy: userOf(req) },
          dedupKey: `hazmat_capture_read:${loadId}`, requestedBy: userOf(req),
        });
      } else {
        runId = startManualAnalysis(admin, orgOf(req), loadId, env).runId;
      }
      await writeAudit(admin, {
        orgId: orgOf(req),
        actorId: userOf(req),
        action: "hazmat.load_submitted",
        entity: "hazmat_loads",
        entityId: loadId,
        meta: { via: "driver_capture", runId, path: usePhoto ? "reader" : "manual" },
      });
      res.status(202).json({ runId });
    }),
  );

  // GET /api/me/hazmat/loads — the driver's OWN capture history (newest first). Without this list a
  // verdict is unreachable the moment the driver leaves the screen — the hub screen reads it to make
  // every past check re-findable. Same ownership rule as everywhere here: created_by = caller only.
  router.get(
    "/loads",
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const { data, error } = await admin
        .from("hazmat_loads")
        .select("id, status, created_at, load_id, source_read_id")
        .eq("org_id", orgOf(req))
        .eq("created_by", userOf(req))
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) {
        res.status(500).json(apiError("query_failed", "Could not load your hazmat checks."));
        return;
      }
      const loads = (data ?? []) as Array<{ id: string; status: string; created_at: string; load_id: string | null; source_read_id: string | null }>;
      // D-LW16: which stop asks for the four-side placard photo, and whether any placard is required.
      const facts = await placardPhotoFacts(admin, orgOf(req), loads);

      // Latest run outcome per load, one query for the page (≤50 loads) — newest row wins.
      const latestOutcome = new Map<string, string>();
      if (loads.length > 0) {
        const { data: runs } = await admin
          .from("hazmat_runs")
          .select("load_id, outcome, created_at")
          .in("load_id", loads.map((l) => l.id))
          .order("created_at", { ascending: false });
        for (const r of (runs ?? []) as Array<{ load_id: string; outcome: string }>) {
          if (!latestOutcome.has(r.load_id)) latestOutcome.set(r.load_id, r.outcome);
        }
      }

      res.json({
        loads: loads.map((l) => ({
          id: l.id,
          status: l.status,
          created_at: l.created_at,
          latest_outcome: latestOutcome.get(l.id) ?? null,
          load_id: l.load_id,
          placard_stop_id: facts.get(l.id)?.placardStopId ?? null,
          placards_required: facts.get(l.id)?.placardsRequired ?? null,
        })),
      });
    }),
  );

  // GET /api/me/hazmat/loads/:id — the driver's own load (verdict header).
  router.get(
    "/loads/:id",
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const own = await ownLoad(admin, orgOf(req), userOf(req), param(req, "id"));
      if (!own) {
        res.status(404).json(apiError("not_found", "Load not found."));
        return;
      }
      const load = await getLoad(admin, orgOf(req), param(req, "id"));
      if (!load) {
        res.status(404).json(apiError("not_found", "Load not found."));
        return;
      }
      res.json({ load });
    }),
  );

  // GET /api/me/hazmat/loads/:id/runs — the immutable analysis history = the verdict (reasons + citations).
  router.get(
    "/loads/:id/runs",
    asyncHandler(async (req: Request, res: Response) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const own = await ownLoad(admin, orgOf(req), userOf(req), param(req, "id"));
      if (!own) {
        res.status(404).json(apiError("not_found", "Load not found."));
        return;
      }
      const result = await listRuns(admin, orgOf(req), param(req, "id"));
      if (isServiceError(result)) {
        fail(res, result);
        return;
      }
      res.json(result);
    }),
  );

  return router;
}
