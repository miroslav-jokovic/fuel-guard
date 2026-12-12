import { Router, type Request, type Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ORG_CALL_LINES,
  changeEquipmentRequestSchema,
  driverHosState,
  orgCallLines,
  type DriverHomeTimeResponse,
  type DriverHosResponse,
  type DriverIdleResponse,
  driverIdleQuerySchema,
  endShiftRequestSchema,
  scoreLeaderboardEnabled,
  startShiftRequestSchema,
  toFeatureMap,
} from "@silvicom/shared";
import { requireAuth, requireRole, requireOrg } from "../../../middleware/auth.js";
import { driverWriteLimit } from "../../../middleware/driverWriteLimit.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { driverTextLineNumber } from "../../../lib/sms.js";
import { writeAudit } from "../../../lib/audit.js";
import {
  changeEquipment,
  endShift,
  getActiveSession,
  getEquipmentPickList,
  resolveDriverId,
  startShift,
  type DutyResult,
} from "../dutySessions.js";
import { meLoadsRouter } from "./meLoads.js";
import { meReferralsRouter } from "./meReferrals.js";
import { meBreakdownsRouter } from "./meBreakdowns.js";
import { meDocumentsRouter } from "./meDocuments.js";
import type { ConfiguredRecipients } from "../../recruiting/index.js";
import { readDriverHosClock } from "../../samsara/index.js";
import { readDriverHomeTime } from "../../roster/index.js";
import { readIdleDriverBoard } from "../../idle/index.js";
import { getDriverLeaderboard, getDriverScore } from "../../performance/index.js";
import { getResolvedFeatures } from "../driverAppFeatures.js";
import { requestClosure } from "../accountClosure.js";

/**
 * Driver self-service endpoints (Driver App, Phases 1 + 3A). Identity is ALWAYS resolved server-side
 * from the verified JWT (req.auth) — never from the request body. RLS (0084/0086) is the real
 * boundary; these endpoints add server logic + audit on top.
 */
export function meRouter(deps: { recipientsFor: (admin: SupabaseClient) => ConfiguredRecipients }): Router {
  const router = Router();
  router.use(requireAuth);
  // D57: per-`sub` write limits + daily caps. After requireAuth, because the key IS the JWT sub.
  router.use(driverWriteLimit());

  /** Every driver route below needs the caller's roster driver row; 404 when no login is linked (D3). */
  const driverOnly = [requireOrg, requireRole("driver")] as const;

  // The signed-in driver's own context: their driver record + assigned vehicle(s). Bootstrap call.
  router.get(
    "/driver",
    ...driverOnly,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const userId = req.auth!.userId;

      const { data: driver } = await admin
        .from("drivers")
        .select("id, full_name, status, employee_id, phone")
        .eq("org_id", orgId)
        .eq("user_id", userId)
        .maybeSingle();
      if (!driver) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }

      const { data: vehicles } = await admin
        .from("vehicles")
        .select("id, unit_number, make, model, fuel_type, tank_capacity_gal, current_odometer")
        .eq("org_id", orgId)
        .eq("assigned_driver_id", driver.id)
        .order("unit_number", { ascending: true });

      // Entitlements ride the bootstrap payload so the app can hide a module's surfaces on the
      // first render rather than flashing a button that 403s (D55 layer 3, D29 no-waterfall).
      // REGRESSION GUARD: this read was silently dropped once in a refactor and the contract's old
      // `.default([])` masked it — `modules` is now REQUIRED by the shared contract, so dropping it
      // again fails the client parse loudly instead of disabling every module quietly.
      const { data: modules } = await admin
        .from("org_modules")
        .select("module_key, enabled, config")
        .eq("org_id", orgId);

      // The RESOLVED feature set (Phase 4): released × entitled × org rows × this driver's
      // overrides, computed by the one shared rule. The app consumes this; it never re-derives.
      const features = await getResolvedFeatures(
        admin,
        orgId,
        driver.id,
        (modules ?? []) as { module_key: string; enabled: boolean; config: Record<string, unknown> }[],
      );

      // Q-LW7 (0709) and DF-8 (0712): the numbers the app's Call rows dial, from the one catalogue. A failed read is "no
      // numbers" — no rows, not a broken bootstrap.
      const { data: org } = await admin
        .from("organizations")
        .select(ORG_CALL_LINES.map((l) => l.column).join(", "))
        .eq("id", orgId)
        .maybeSingle();
      const callLines = orgCallLines(org as Record<string, unknown> | null);
      // `dispatchPhone` stays for apps that predate `callLines` (the hazmat screen's "Call dispatch").
      const dispatchPhone = callLines.find((l) => l.key === "dispatch")?.phone ?? null;

      // D-RW83: where a BREAKDOWN text goes — the driver line's own sender number, never a copy (null = no texting line).
      const textLine = driverTextLineNumber(getAppLocals(req).env);

      res.json({ driver, vehicles: vehicles ?? [], modules: modules ?? [], features, dispatchPhone, callLines, textLine });
    }),
  );

  // ── Duty sessions (Phase 3A — D43/D44) ──────────────────────────────────────
  // A driver's equipment is a time-ranged fact they assert, not a static admin column. These four
  // endpoints are the only write path: the DB grants drivers no write policy at all (0086), so a
  // driver hitting PostgREST directly can read their own duty history and change nothing.

  /**
   * The check-in pick list. Served with the service role and a minimal projection precisely so RLS
   * can stay closed on `vehicles`/`trailers` — a driver picks a truck without being handed the
   * fleet's odometers, capacities or cost basis.
   */
  router.get(
    "/equipment",
    ...driverOnly,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      res.json(await getEquipmentPickList(admin, orgId, driverId));
    }),
  );

  /** The caller's active shift + its equipment segments, or `{ session: null }` when off duty. */
  router.get(
    "/shift",
    ...driverOnly,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      res.json({ session: await getActiveSession(admin, orgId, driverId) });
    }),
  );

  /**
   * Shared tail for the three shift mutations: resolve the driver, run the operation, translate a
   * conflict into its 409 envelope, and audit the result. The conflict body carries who holds the
   * unit and since when, because the app must show that before offering `take_over` (D44.6).
   */
  const runShiftMutation = async (
    req: Request,
    res: Response,
    action: string,
    op: (admin: SupabaseClient, orgId: string, driverId: string) => Promise<DutyResult>,
  ): Promise<void> => {
    const admin = getSupabaseAdmin(getAppLocals(req).env);
    const orgId = req.auth!.orgId!;
    const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
    if (!driverId) {
      res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
      return;
    }

    const result = await op(admin, orgId, driverId);
    if (!result.ok) {
      res
        .status(result.status)
        .json({ ...apiError(result.code, result.message), ...(result.conflict ? { conflict: result.conflict } : {}) });
      return;
    }

    await writeAudit(admin, {
      orgId,
      actorId: req.auth!.userId,
      action,
      entity: "driver_duty_sessions",
      entityId: result.session?.id,
      meta: { driver_id: driverId },
    });
    res.json({ session: result.session });
  };

  /** Start the day: truck required, trailer optional ("bobtail / not hooked yet" is first-class). */
  router.post(
    "/shift/start",
    ...driverOnly,
    validateBody(startShiftRequestSchema),
    asyncHandler(async (req, res) => {
      const body = res.locals.body as ReturnType<typeof startShiftRequestSchema.parse>;
      await runShiftMutation(req, res, "duty.shift_started", (admin, orgId, driverId) =>
        startShift(admin, orgId, driverId, body),
      );
    }),
  );

  /** Drop-and-hook / truck swap. Opens a new segment; deliberately does NOT end the shift. */
  router.post(
    "/shift/equipment",
    ...driverOnly,
    validateBody(changeEquipmentRequestSchema),
    asyncHandler(async (req, res) => {
      const body = res.locals.body as ReturnType<typeof changeEquipmentRequestSchema.parse>;
      await runShiftMutation(req, res, "duty.equipment_changed", (admin, orgId, driverId) =>
        changeEquipment(admin, orgId, driverId, body),
      );
    }),
  );

  /** Sign off. Idempotent, so an offline end-of-day that drains twice is a no-op rather than an error. */
  router.post(
    "/shift/end",
    ...driverOnly,
    validateBody(endShiftRequestSchema),
    asyncHandler(async (req, res) => {
      const body = res.locals.body as ReturnType<typeof endShiftRequestSchema.parse>;
      await runShiftMutation(req, res, "duty.shift_ended", (admin, orgId, driverId) =>
        endShift(admin, orgId, driverId, body),
      );
    }),
  );

  // ── Score (Phase 5 — D24) ──────────────────────────────────────────
  // The signed-in driver's own frozen weekly grades. A read: RLS (0084 dpw_driver_scope) scopes the
  // driver to their own rows and the service layers on the cohort count they could never read
  // themselves, so "rank #4 of 23" is assembled without leaking a single other row.
  router.get(
    "/score",
    ...driverOnly,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      res.json(await getDriverScore(admin, orgId, driverId));
    }),
  );

  // ── Home time, read side (DF-18, S8e, D-HT21) ─────────────────────────────────────────────────
  // The live period and the last that ended, by the office's one state rule. Asking for home time waits on B-MK8.
  router.get(
    "/home-time",
    ...driverOnly,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      const body: DriverHomeTimeResponse = await readDriverHomeTime(admin, orgId, driverId, new Date());
      res.json(body);
    }),
  );

  // ── Idle time for a week of the score (DF-13, S8f) ───────────────────────────────────────────────
  // The driver's own row of the office Idling page's Drivers tab, for the range asked (the app asks for its score week).
  router.get(
    "/idle",
    ...driverOnly,
    asyncHandler(async (req, res) => {
      const parsed = driverIdleQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        res.status(400).json(apiError("invalid_range", "Ask for a range of at most 31 days, from and to as YYYY-MM-DD"));
        return;
      }
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      const { from, to } = parsed.data;
      const mine = (await readIdleDriverBoard(admin, orgId, from, to)).find((r) => r.driverId === driverId);
      const body: DriverIdleResponse = {
        from,
        to,
        idle: mine ? { engineOnH: mine.engineOnH, idleH: mine.idleH, avoidableH: mine.avoidableH, idlePct: mine.idlePct } : null,
      };
      res.json(body);
    }),
  );

  // ── Hours of service left (DF-12, S8b, D-DA8) ─────────────────────────────────────────────────
  // Samsara's clocks as the 5-minute poll last stored them, with their age — shown, never computed or edited.
  router.get(
    "/hos",
    ...driverOnly,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      const { linked, hos } = await readDriverHosClock(admin, orgId, driverId);
      const body: DriverHosResponse = { state: driverHosState(linked, hos, new Date()), hos };
      res.json(body);
    }),
  );

  // ── Fleet leaderboard (D-DB18, 2026-09-07) ──────────────────────────────────
  // The one driver read that crosses into colleagues' rows, so it is fenced twice: the service's
  // projection (top five first names + grades, plus the viewer) and the org's `tab.score.leaderboard`
  // opt-out, checked HERE so a fleet that reads rank as a secret is honoured whatever the app asks.
  // `dpw_driver_scope` is untouched — this is an API projection, not a policy change.
  router.get(
    "/score/leaderboard",
    ...driverOnly,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }
      const { data: modules } = await admin
        .from("org_modules")
        .select("module_key, enabled, config")
        .eq("org_id", orgId);
      const features = await getResolvedFeatures(
        admin,
        orgId,
        driverId,
        (modules ?? []) as { module_key: string; enabled: boolean; config: Record<string, unknown> }[],
      );
      if (!scoreLeaderboardEnabled(toFeatureMap(features))) {
        res.status(404).json(apiError("feature_off", "This fleet does not show the leaderboard"));
        return;
      }
      res.json(await getDriverLeaderboard(admin, orgId, driverId));
    }),
  );

  // ── Loads (Phase 3B — D45/D46/D47; T1 N-9) — the load routes live in meLoads.ts ──
  router.use(meLoadsRouter());
  router.use(meReferralsRouter(deps));
  router.use(meBreakdownsRouter());
  router.use(meDocumentsRouter());

  /**
   * Account closure — the driver asks for their company-issued login to be closed (P4.2, D-PR8).
   *
   * ── WHAT REPLACED WHAT, AND WHY THE OLD ROUTE IS GONE RATHER THAN REOPENED ─────────────────────
   * `POST /delete-account` stood here since 2026-08-07 returning 403, with a comment arguing that
   * Apple 5.1.1(v) does not bind an app with no self-registration. That argument is still correct
   * and it was never the whole question: a driver who leaves a carrier has a real interest in their
   * login not working the next day, and "contact your fleet manager" is an answer only for a driver
   * who is on speaking terms with their fleet manager. 5.1.1(ix) is the clause that applies to a
   * regulated industry, and it asks for a customer-service flow rather than silence.
   *
   * So the capability the old route refused to hand a driver — unlink the roster row, destroy the
   * auth user — is STILL refused, and rightly: that is offboarding and it belongs to the fleet. What
   * this one grants is narrower and is the driver's to have. It closes the login and files a request.
   * The roster row, the qualification file and every load they ever ran are untouched.
   *
   * Rate-limited with the other driver writes and audited. No body: see accountClosureContract.
   */
  router.post(
    "/account/closure-request",
    ...driverOnly,
    driverWriteLimit,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const driverId = await resolveDriverId(admin, orgId, req.auth!.userId);
      if (!driverId) {
        res.status(404).json(apiError("no_driver_record", "No driver record is linked to this account"));
        return;
      }

      const { created } = await requestClosure(admin, orgId, driverId, req.auth!.userId);

      // Audited even on a retry: "the phone asked again" is itself worth having on the record when
      // somebody later reconstructs why a login stopped working.
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "driver.account_closure_requested",
        entity: "driver_account_closure_requests",
        entityId: driverId,
        meta: { driver_id: driverId, already_open: !created },
      });

      res.json({ ok: true, already: !created });
    }),
  );

  return router;
}
