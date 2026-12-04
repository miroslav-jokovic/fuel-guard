import { Router, type Request } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  driverBreakdownRequestSchema,
  type DriverBreakdownRequest,
  type DriverBreakdownUnit,
  type DriverBreakdownUnitsResponse,
} from "@silvicom/shared";
import { requireOrg, requireRole } from "../../../middleware/auth.js";
import { requireModule } from "../../../middleware/requireModule.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { isBreakdownFailure, listBreakdowns, reportBreakdownFromDriver } from "../../roadrepair/index.js";
import { readTruckLoadTrailer } from "../../loads/index.js";
import { resolveDriverId } from "../dutySessions.js";

/**
 * "Report a breakdown" (DRIVER-APP-ENTERPRISE-PLAN S8a, DF-11; Q-DA3 (a), ruled 2026-12-04). Behind module
 * `roadrepair` like every Breakdowns screen, so it is dark until the platform console turns Breakdowns on.
 *
 * ── WHICH UNITS ARE THE DRIVER'S ─────────────────────────────────────────────────────────────────
 * The truck is the one the roster assigns them (`vehicles.assigned_driver_id`, the bootstrap's own read; measured
 * 12-04: no driver holds two). The trailer is the one on the load that truck hauls now (`readTruckLoadTrailer`,
 * D-TL1) — not the GPS pairing, which 40 trucks hold twice. A driver with no truck, or a truck on no load, is offered
 * less; the phone never sends a unit id, so a driver can only report their own.
 *
 * Damage/shortage and refused load are not here: Q-DA3 (c) gives them their own plan.
 */
export function meBreakdownsRouter(): Router {
  const router = Router();
  const gate = [requireOrg, requireRole("driver"), requireModule("roadrepair")] as const;

  router.get(
    "/breakdowns/units",
    ...gate,
    asyncHandler(async (req, res) => {
      const ctx = await driverUnits(req);
      if (!ctx) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      const open = await listBreakdowns(ctx.admin, ctx.orgId, { state: "open" });
      const status = (kind: "truck" | "trailer", id: string) =>
        open.find((b) => (kind === "truck" ? b.vehicleId : b.trailerId) === id)?.status ?? null;
      const unit = (kind: "truck" | "trailer", u: { id: string; unitNumber: string | null } | null): DriverBreakdownUnit | null =>
        u ? { ...u, openStatus: status(kind, u.id) } : null;
      const body: DriverBreakdownUnitsResponse = { truck: unit("truck", ctx.truck), trailer: unit("trailer", ctx.trailer) };
      res.json(body);
    }),
  );

  router.post(
    "/breakdowns",
    ...gate,
    validateBody(driverBreakdownRequestSchema),
    asyncHandler(async (req, res) => {
      const ctx = await driverUnits(req);
      if (!ctx) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      const body = res.locals.body as DriverBreakdownRequest;
      const target = body.unit_kind === "truck" ? ctx.truck : ctx.trailer;
      if (!target) {
        res.status(409).json(apiError("no_unit", `No ${body.unit_kind} is assigned to you right now — call dispatch`));
        return;
      }
      const r = await reportBreakdownFromDriver(ctx.admin, ctx.orgId, req.auth!.userId, { kind: body.unit_kind, id: target.id }, body);
      if (isBreakdownFailure(r)) {
        res.status(r.status).json(apiError(r.code, r.message));
        return;
      }
      if (r.outcome !== "replayed") {
        await writeAudit(ctx.admin, {
          orgId: ctx.orgId, actorId: req.auth!.userId, action: "roadrepair.breakdown_reported_by_driver",
          entity: "breakdowns", entityId: r.id, meta: { unitKind: body.unit_kind, outcome: r.outcome, driverId: ctx.driverId },
        });
      }
      res.status(r.outcome === "opened" ? 201 : 200).json({ outcome: r.outcome });
    }),
  );

  return router;
}

type Unit = { id: string; unitNumber: string | null };

async function driverUnits(
  req: Request,
): Promise<{ admin: SupabaseClient; orgId: string; driverId: string; truck: Unit | null; trailer: Unit | null } | null> {
  const admin = getSupabaseAdmin(getAppLocals(req).env);
  const orgId = req.auth!.orgId!;
  const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
  if (!driverId) return null;
  const { data, error } = await admin
    .from("vehicles")
    .select("id, unit_number")
    .eq("org_id", orgId)
    .eq("assigned_driver_id", driverId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`the driver's truck could not be read: ${error.message}`);
  const truck = data ? { id: String(data.id), unitNumber: (data.unit_number as string | null) ?? null } : null;
  const onLoad = truck ? await readTruckLoadTrailer(admin, orgId, truck.id) : null;
  const trailer = onLoad?.trailerId ? { id: onLoad.trailerId, unitNumber: onLoad.trailerUnitNumber } : null;
  return { admin, orgId, driverId, truck, trailer };
}
