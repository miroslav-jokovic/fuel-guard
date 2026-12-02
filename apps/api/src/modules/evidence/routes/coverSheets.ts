import { Router } from "express";
import type { Request, Response } from "express";
import {
  coverSheetRequestSchema,
  organizationTimezone,
  todayInZone,
  unitCoverSheetRequestSchema,
  type CoverSheetRequest,
  type UnitCoverSheetRequest,
} from "@silvicom/shared";
import { requireOrg, requireSection } from "../../../middleware/auth.js";
import { apiError, asyncHandler, validateBody } from "../../../lib/http.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { getAppLocals } from "../../../lib/appLocals.js";
import { renderCoverSheets, renderUnitCoverSheets, type CoverSheetDriver, type CoverSheetUnit } from "../coverSheetPdf.js";

/**
 * `POST /api/compliance/cover-sheets` → a PDF, one scan cover sheet per driver, in the order asked
 * (DRIVER-PAPER-INTAKE-PLAN PI1). Mounted inside the compliance router, which has run `requireAuth`.
 *
 * Gated on `roster: manage`: the sheet exists to file papers into a driver's file, which is that
 * section's write (D-UF5), so it is the same reader the Drivers page's selection bar is shown to.
 * Writes nothing; there is no row to audit. A driver id outside this organization refuses the whole
 * print rather than leaving a gap the person stacking folders would not notice.
 */
export function coverSheetsRouter(): Router {
  const router = Router();
  router.post(
    "/cover-sheets",
    requireOrg,
    requireSection("roster", "manage"),
    validateBody(coverSheetRequestSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const { driverIds } = res.locals.body as CoverSheetRequest;
      const orgId = req.auth!.orgId!;
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const unique = [...new Set(driverIds)];

      const { data, error } = await admin
        .from("drivers")
        .select("id, full_name, employee_id, hire_date")
        .eq("org_id", orgId)
        .in("id", unique);
      if (error) throw new Error(error.message);
      const byId = new Map(
        ((data ?? []) as Array<{ id: string; full_name: string; employee_id: string | null; hire_date: string | null }>).map((d) => [
          d.id,
          { id: d.id, fullName: d.full_name, employeeId: d.employee_id, hireDate: d.hire_date } satisfies CoverSheetDriver,
        ]),
      );
      if (unique.some((id) => !byId.has(id))) {
        res.status(404).json(apiError("driver_not_found", "One of those drivers is not on this organization's roster."));
        return;
      }

      const { printedOn } = await carrierDay(admin, orgId);
      const pdf = await renderCoverSheets(unique.map((id) => byId.get(id)!), printedOn);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="driver-cover-sheets-${printedOn}.pdf"`);
      res.send(pdf);
    }),
  );

  /**
   * `POST /api/compliance/unit-cover-sheets` → one sheet per truck and trailer, in the order asked, then
   * the Company's when asked for (UNIT-PAPER-INTAKE-PLAN UPI2). Gated on `equipment: manage` — a unit's
   * papers are the equipment section's (`fileSectionFor`, D-UF5), and the Company sheet only ever carries
   * the fleet papers that section owns (insurance, IFTA). Read from the matrix, never a role list
   * (Q-UPI4 (a)): a technician prints sheets the day the owner raises their equipment access.
   * A unit outside this organization refuses the whole print, as the driver sheet does.
   */
  router.post(
    "/unit-cover-sheets",
    requireOrg,
    requireSection("equipment", "manage"),
    validateBody(unitCoverSheetRequestSchema),
    asyncHandler(async (req: Request, res: Response) => {
      const body = res.locals.body as UnitCoverSheetRequest;
      const orgId = req.auth!.orgId!;
      const admin = getSupabaseAdmin(getAppLocals(req).env);
      const tractorIds = [...new Set(body.tractorIds)];
      const trailerIds = [...new Set(body.trailerIds)];

      const sheets: CoverSheetUnit[] = [];
      if (tractorIds.length) {
        const { data, error } = await admin.from("vehicles").select("id, unit_number, vin, plate, plate_state").eq("org_id", orgId).in("id", tractorIds);
        if (error) throw new Error(error.message);
        const byId = new Map(((data ?? []) as UnitRow[]).map((u) => [u.id, u]));
        if (tractorIds.some((id) => !byId.has(id))) {
          res.status(404).json(apiError("unit_not_found", "One of those trucks is not in this organization's fleet."));
          return;
        }
        for (const id of tractorIds) sheets.push(unitSheet("tractor", byId.get(id)!));
      }
      if (trailerIds.length) {
        const { data, error } = await admin.from("trailers").select("id, unit_number, vin, plate, plate_state").eq("org_id", orgId).in("id", trailerIds);
        if (error) throw new Error(error.message);
        const byId = new Map(((data ?? []) as UnitRow[]).map((u) => [u.id, u]));
        if (trailerIds.some((id) => !byId.has(id))) {
          res.status(404).json(apiError("unit_not_found", "One of those trailers is not in this organization's fleet."));
          return;
        }
        for (const id of trailerIds) sheets.push(unitSheet("trailer", byId.get(id)!));
      }

      const { printedOn, name } = await carrierDay(admin, orgId);
      if (body.company) sheets.push({ subjectType: "organization", id: orgId, name: name ?? "Company" });

      const pdf = await renderUnitCoverSheets(sheets, printedOn);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Content-Disposition", `attachment; filename="unit-cover-sheets-${printedOn}.pdf"`);
      res.send(pdf);
    }),
  );
  return router;
}

type UnitRow = { id: string; unit_number: string; vin: string | null; plate: string | null; plate_state: string | null };

const unitSheet = (subjectType: "tractor" | "trailer", u: UnitRow): CoverSheetUnit =>
  ({ subjectType, id: u.id, unitNumber: u.unit_number, vin: u.vin, plate: u.plate, plateState: u.plate_state });

/** The carrier's calendar day for "Printed", as the unit files judge theirs (D-PREC5), and its name. */
async function carrierDay(admin: ReturnType<typeof getSupabaseAdmin>, orgId: string): Promise<{ printedOn: string; name: string | null }> {
  const { data: org, error } = await admin.from("organizations").select("name, operating_hours").eq("id", orgId).maybeSingle();
  if (error) throw new Error(error.message);
  return { printedOn: todayInZone(new Date(), organizationTimezone(org?.operating_hours)), name: (org?.name as string | undefined) ?? null };
}
