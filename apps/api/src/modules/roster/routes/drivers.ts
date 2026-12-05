import { Router, type Response } from "express";
import {
  DRIVER_IDENTITY_ROLES,
  EMPLOYED_DRIVER_STATUSES,
  isApplicantStatus,
  callerCanManage,
  driverCreateSchema,
  driverUpdateSchema,
  touchesDriverLifecycle,
  resolveDriverUpdate,
  driverEmailProblem,
  driverEmailProblemText,
  type DriverCreateRequest,
  type DriverUpdateContext,
  type DriverUpdateRequest,
} from "@silvicom/shared";
import { requireSection, requireAnySection, requireAuth, requireOrg, requireRole } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { writeAudit } from "../../../lib/audit.js";
import { reconcileDrivers, mergeDriverPair } from "../driverReconcile.js";
import { createDriverRecord, DRIVER_LIST_COLS } from "../driverCreate.js";

/**
 * Driver ROSTER — the admin-owned master-data surface for people (Master Data plan §6, M2 slice).
 *
 * Two things live here and they are not the same thing:
 *   the ROSTER RECORD  — who works here, their CDL, their medical card. Exists with or without a login.
 *   APP ACCESS         — a login bound to that record, issued as a username + password from
 *                        routes/credentials.ts (DRIVER-CREDENTIALS-PLAN.md DC9). The emailed
 *                        `POST /:id/invite` that once started it was retired on 2026-09-04.
 *
 * Before this router there was no way to create a driver at all: every row in `drivers` was
 * auto-created by the Samsara sync or the EFS name matcher. Anything created here is marked
 * `identity_source = 'manual'`, which is the flag the sync reads to stop overwriting admin edits.
 *
 * Gating follows the `fleet` section matrix (packages/shared/src/auth.ts) — the single source of
 * truth the RLS policies in 0097–0101 mirror. Issuing app access (routes/credentials.ts) is
 * narrower than editing master data (admin + fleet_manager only): it hands out a login, not a
 * phone number.
 *
 * DEACTIVATION IS A STATUS EDIT, not its own endpoint. `PATCH { status: 'terminated' }` is the whole
 * mechanism: `auth_driver_id()` (0083) resolves only 'active' drivers, so a non-active roster row
 * stops resolving in the driver app on the next request — no session to revoke, no second code path
 * that can disagree with the first. The roster row itself is never deleted; §391.51(c) retains the
 * qualification file for three years past the end of employment.
 */

/** The full profile — every column 0098 added, minus the ones another surface owns (app credentials,
 *  telematics HOS snapshots, the EFS card link). Same one-literal rule as above.
 *
 *  ONE snapshot column is read, never written: `current_hos_vehicle`, the truck Samsara last saw this
 *  driver in (0111). The driver page's header names the driver's truck (DRIVER-PAGE-REDESIGN-PLAN
 *  D-DP4), and this is the same column the roster's "Current truck" shows — derived from where it
 *  lives rather than a second answer to "which truck". The sync owns it; no edit path names it.
 *
 *  `archived_at` joined it the same day: the contract has carried it since 0235, but this literal never
 *  selected it, so every detail response parsed it as its default (null) — an archived driver's page
 *  could not have said so. Pinned by "selects every column the detail contract carries". */
export const DRIVER_DETAIL_COLS =
  "id, current_hos_vehicle, archived_at, full_name, first_name, middle_name, last_name, status, driver_type, employee_id, email, phone, phone_alt, date_of_birth, hire_date, termination_date, address_line1, address_line2, city, state, postal_code, emergency_contact_name, emergency_contact_phone, emergency_contact_relation, cdl_number, cdl_state, cdl_class, cdl_issued_at, cdl_expires_at, cdl_restrictions, medical_card_expires_at, medical_examiner_name, medical_registry_number, pay_type, pay_rate, per_diem, settlement_company, eld_id, identity_source, app_access_enabled, user_id, samsara_driver_id, return_to_duty_required, is_shared_login, email_source, created_at, updated_at";

/** The compliance-relevant fields, whose BEFORE and AFTER values go into the audit row rather than
 *  just the field name. A DOT auditor asks when a medical card expiry changed and to what; they do
 *  not ask about somebody's home address, and copying every edited value into a log an admin can read
 *  would turn the audit trail into a second, less protected copy of the driver's personal file. */
const AUDITED_VALUE_FIELDS = [
  "status", "termination_date", "cdl_number", "cdl_expires_at", "medical_card_expires_at", "driver_type",
  // Marking a record "not a person" stops the follow-up desk calling it (Q-WD17) — who did that, and
  // when, is the question a missed safety call raises.
  "is_shared_login",
] as const;

/**
 * An address whose domain is a well-known one cut short ("gmail.co") bounces whoever typed it (D-ORC115).
 * Refused with the same sentence the driver page shows, before any read. Typed in 360 = 'manual', so a
 * 28-character address passes: a person saving it is the confirmation McLeod's copy lacks.
 */
function refusedCutOffEmail(res: Response, email: string | null | undefined): boolean {
  const problem = email ? driverEmailProblem(email, "manual") : null;
  if (!problem) return false;
  res.status(422).json(apiError("email_cut_off", driverEmailProblemText(problem)));
  return true;
}

export function rosterDriversRouter(): Router {
  const router = Router();
  router.use(requireAuth);

  const canView = requireSection("roster", "view");
  /**
   * Create + edit a driver row, which is a RECRUITMENT action as much as a fleet one.
   *
   * An applicant is a `drivers` row — `driver_employment_history.driver_id` references it — so a
   * recruiter cannot work without writing this table. Granting them `roster: manage` to get there
   * would also hand over vehicles, trailers and terminals through seventeen other policies, which is
   * the leak the `recruitment` section was introduced to close. So the two section role-sets are
   * UNIONED here, by name, on these two routes only, and migration 0212 mirrors it in
   * `drivers_write`. Everything else on this router stays fleet-only, including enrolment for app
   * access (`DRIVER_IDENTITY_ROLES`), which hands out a login.
   *
   * A UNION of two section questions (`requireAnySection`), not the union of their shipped role sets
   * it was until SP11: the spread form computed its list once at module load, so an org that took
   * Recruitment away from its recruiters still saw them write here, and one that granted it to
   * somebody saw them refused. Same four roles under the shipped matrix — admin, fleet_manager,
   * safety_manager, recruiter.
   */
  const canWriteDriver = requireAnySection(["roster", "manage"], ["recruitment", "manage"]);

  // List the org's drivers (managers + dispatch/audit read).
  router.get(
    "/",
    requireOrg,
    canView,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      // The employed roster. An applicant is a drivers row (D-HIRE5) but not somebody the fleet
      // manages yet; Recruitment lists them until they are hired.
      const showArchived = String(req.query.archived ?? "") === "true";
      const { data, error } = await admin
        .from("drivers")
        .select(DRIVER_LIST_COLS)
        .eq("org_id", req.auth!.orgId!)
        .in("status", [...EMPLOYED_DRIVER_STATUSES])
        // Archived rows leave the ROSTER and nothing else (0235). `?archived=true` is the other half
        // of the same list rather than a second endpoint — the "Archived" chip is a filter over one
        // set of people, and splitting it would let the two views drift in columns or ordering.
        .filter("archived_at", showArchived ? "not.is" : "is", null)
        .order("full_name", { ascending: true });
      if (error) {
        res.status(500).json(apiError("db_error", "Could not list drivers"));
        return;
      }
      res.json({ drivers: data ?? [] });
    }),
  );

  // Create a roster driver — the fleet managers, plus the recruiter (see canWriteDriver).
  router.post(
    "/",
    requireOrg,
    canWriteDriver,
    validateBody(driverCreateSchema),
    asyncHandler(async (req, res) => {
      const body = res.locals.body as DriverCreateRequest;
      if (refusedCutOffEmail(res, body.email)) return;
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;

      const created = await createDriverRecord(admin, orgId, req.auth!.userId, body);
      if ("error" in created) {
        res.status(500).json(apiError("db_error", "Could not create driver"));
        return;
      }
      const data = created.driver;

      res.status(201).json({ driver: data });
    }),
  );

  // The full profile behind one roster row (managers + dispatch/audit read).
  router.get(
    "/:id",
    requireOrg,
    canView,
    asyncHandler(async (req, res) => {
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const { data, error } = await admin
        .from("drivers")
        .select(DRIVER_DETAIL_COLS)
        .eq("id", String(req.params.id ?? ""))
        // Tenant scope on the query, not on the result: a cross-org id must be indistinguishable
        // from one that does not exist.
        .eq("org_id", req.auth!.orgId!)
        .maybeSingle();
      if (error) {
        res.status(500).json(apiError("db_error", "Could not load driver"));
        return;
      }
      if (!data) {
        res.status(404).json(apiError("not_found", "Driver not found"));
        return;
      }
      res.json({ driver: data });
    }),
  );

  // Edit master data (admin/fleet_manager/safety_manager). Before this existed, every column 0098
  // added was write-once: a driver created with a mistyped CDL expiry stayed that way forever.
  router.patch(
    "/:id",
    requireOrg,
    canWriteDriver,
    validateBody(driverUpdateSchema),
    asyncHandler(async (req, res) => {
      const body = res.locals.body as DriverUpdateRequest;

      // A recruiter edits the applicant's row but does not move them through their employment
      // lifecycle: `status` and `termination_date` start the §391.51(c) retention clock and end the
      // driver's app access (auth_driver_id() resolves only `active` rows). Refused FIRST — before
      // the admin client is even constructed, so a rejected edit touches no database at all — and
      // refused on the FIELD rather than on the value `terminated`, so un-terminating is closed with
      // it. Migration 0213 mirrors this on the PostgREST path, which the service role here bypasses.
      // Asked of the ORG's roster answer (the `sections` claim), the question `requireSection` and
      // the hire route ask — `canWriteDriverLifecycle` reads the shipped matrix only (SP11).
      if (touchesDriverLifecycle(body) && !callerCanManage(req.auth!.role, "roster", req.auth!.sections)) {
        res
          .status(403)
          .json(apiError("forbidden", "Changing a driver's employment status is a fleet action."));
        return;
      }

      // A shared login silences the follow-up desk for the record (Q-WD17), so it is the fleet's call,
      // asked of the same roster answer as the lifecycle above — a recruiter edits applicants, not that.
      if ("is_shared_login" in body && !callerCanManage(req.auth!.role, "roster", req.auth!.sections)) {
        res.status(403).json(apiError("forbidden", "Marking a record as a shared login is a fleet action."));
        return;
      }

      if (refusedCutOffEmail(res, body.email)) return;

      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const orgId = req.auth!.orgId!;
      const id = String(req.params.id ?? "");

      // Read first: what an edit MEANS depends on the row's current state — whether telematics owns
      // it, whether a termination date already exists, what the untouched name parts are.
      const { data: current } = await admin
        .from("drivers")
        .select("id, status, identity_source, termination_date, first_name, middle_name, last_name")
        .eq("id", id)
        .eq("org_id", orgId)
        .maybeSingle();
      if (!current) {
        res.status(404).json(apiError("not_found", "Driver not found"));
        return;
      }
      // A-9 (APPLICATION-FLOW-V2-PLAN.md): an applicant becomes an active driver only through the hire,
      // which checks the six federal gates and the carrier's switched-on steps (`hireApplicant.ts`, `hireRefusesWithout`, §9 P12).
      // Refused here for the sentence; since 0386 (Q-AW21) the database refuses it too, for every
      // writer (HA011 outside `hire_applicant`), so this is the courtesy, not the guarantee.
      if (isApplicantStatus((current as { status: string }).status) && body.status === "active") {
        res.status(409).json(apiError("use_hire", "An applicant becomes an active driver through Hire, which checks what the hire needs."));
        return;
      }

      const resolved = resolveDriverUpdate(
        body,
        current as unknown as DriverUpdateContext,
        new Date().toISOString().slice(0, 10),
      );

      const { data, error } = await admin
        .from("drivers")
        .update(resolved.patch)
        .eq("id", id)
        .eq("org_id", orgId)
        .select(DRIVER_DETAIL_COLS)
        .single();
      if (error || !data) {
        res.status(500).json(apiError("db_error", "Could not update driver"));
        return;
      }

      const changed: Record<string, unknown> = {};
      for (const f of AUDITED_VALUE_FIELDS) {
        if (f in body) changed[f] = (body as Record<string, unknown>)[f];
      }
      await writeAudit(admin, {
        orgId,
        actorId: req.auth!.userId,
        action: "driver.updated",
        entity: "drivers",
        entityId: id,
        meta: {
          fields: Object.keys(body).sort(),
          changed,
          claimedFromTelematics: resolved.claimedFromTelematics,
          stampedTerminationDate: resolved.stampedTerminationDate,
          // The address itself stays out of the log (personal, see AUDITED_VALUE_FIELDS); the claim is the fact.
          claimedEmail: resolved.claimedEmail,
        },
      });

      // Both flags travel to the CALLER as well as to the audit log (R6a). They are the two things
      // an edit can be true of that change what the row MEANS rather than what it says, and until
      // R6a they were recorded for an auditor and invisible to the person who caused them.
      res.json({
        driver: data,
        claimedFromTelematics: resolved.claimedFromTelematics,
        stampedTerminationDate: resolved.stampedTerminationDate,
        claimedEmail: resolved.claimedEmail,
      });
    }),
  );

  // `POST /:id/invite` — emailing a roster driver an invitation — was retired on 2026-09-04, as
  // DRIVER-CREDENTIALS-PLAN.md DC9 ruled: a driver's login is a username + password issued from
  // this page (`routes/credentials.ts`), never an email link. No web or driver-app surface called
  // it, and no `invites` row on production carried a `driver_id`. The column stays (0102); nothing
  // writes it.

  // Reconcile duplicate / name-only drivers: fold each unmatched (no Samsara id) driver into its Samsara
  // twin. DRY RUN by default (returns the exact merge pairs to review); { apply: true } executes them via
  // the atomic merge_driver() function. Admin/fleet-manager only.
  //
  // ⚠ Narrower than `rolesThatManage("roster")` on purpose, and this is the one where it matters most:
  // a merge moves every fuel, idle, HOS and qualification row off one driver onto another and there is
  // no un-merge. The D-ROS12 split must not widen it to `safety_manager` as a side effect of a rename;
  // if that grant is ever wanted it is a decision somebody makes on its own, in writing.
  router.post(
    "/reconcile",
    requireOrg,
    requireRole(...DRIVER_IDENTITY_ROLES),
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      const orgId = req.auth!.orgId!;
      const apply = (req.body as { apply?: unknown } | undefined)?.apply === true;
      const result = await reconcileDrivers(admin, orgId, { apply });
      // H8's honesty rule applied to a sweep: the audit row says what was merged AND what was refused.
      // A dedup that quietly folded 8 of 10 pairs and logged "8" reads as a complete pass.
      if (apply && (result.merged > 0 || result.skipped.length > 0)) {
        await writeAudit(admin, {
          orgId, actorId: req.auth!.userId, action: "driver.reconciled", entity: "drivers",
          meta: { merged: result.merged, planned: result.planned, skipped: result.skipped.length },
        });
      }
      res.json(result);
    }),
  );

  // Manually link an unmatched driver to a Samsara driver — folds :id (source) INTO { canonicalId }.
  // For the residual single-name cases the auto-reconcile won't touch. Admin/fleet-manager only.
  // ⚠ Narrower than the section for the same reason /reconcile is — it is the same irreversible act,
  // performed one pair at a time.
  router.post(
    "/:id/merge",
    requireOrg,
    requireRole(...DRIVER_IDENTITY_ROLES),
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      const orgId = req.auth!.orgId!;
      const sourceId = String(req.params.id ?? "");
      const canonicalId = String((req.body as { canonicalId?: unknown } | undefined)?.canonicalId ?? "");
      if (!canonicalId) {
        res.status(422).json(apiError("bad_request", "canonicalId is required"));
        return;
      }
      try {
        await mergeDriverPair(admin, orgId, sourceId, canonicalId);
      } catch (e) {
        res.status(422).json(apiError("merge_failed", e instanceof Error ? e.message : "merge failed"));
        return;
      }
      await writeAudit(admin, {
        orgId, actorId: req.auth!.userId, action: "driver.merged", entity: "drivers", entityId: canonicalId,
        meta: { source: sourceId, canonical: canonicalId },
      });
      res.json({ ok: true });
    }),
  );

  return router;
}
