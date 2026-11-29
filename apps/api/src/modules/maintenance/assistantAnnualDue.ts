import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { assistantCapability } from "../../lib/assistantCapability.js";
import { annualDuePageKind, ASSISTANT_TOOL_PAGE, INSPECTION_EXPIRY_WARNING_DAYS, shopAnnualDueToQuery } from "@silvicom/shared";
import { readAnnualDue } from "./inspections/annualDue.js";

/**
 * The assistant's `annual_inspections_due` tool (F21 R6b, 2026-11-10): which trucks and trailers have
 * their §396.17 annual inspection overdue or due within the warning window, from the Shop worklist's
 * "Annual inspection due" group (`GET /api/maintenance/annual-due`, D-MX2).
 *
 * ── WHY IT CALLS `readAnnualDue` AND NOTHING ELSE ────────────────────────────────────────────────
 * `readAnnualDue` is that route's reader: our own inspection records, cut by `inspectionExpiry`, the
 * one "expiring" definition the roster, the inspection form and the dispatch board share
 * (`INSPECTION_EXPIRY_WARNING_DAYS`). This file splits its rows into overdue and due soon by the
 * reader's own `daysRemaining` and renames fields. It never dates an inspection itself.
 *
 * ── WHAT IS NOT HERE ─────────────────────────────────────────────────────────────────────────────
 * A unit with NO recorded inspection is not on this list (the reader's contract: a roster gap, not a
 * shop job), and FleetPal's own dates are not either (the "Dates FleetPal disagrees on" page). The
 * answer says so, so "nothing due" is never read as "every unit inspected".
 *
 * Gated as its page is: `maintenance: view` (`assistantContract.ts`).
 *
 * ORG-SCOPED: `readAnnualDue`'s roster reads filter `org_id`.
 */

export const ANNUAL_DUE_SOURCE = "Shop worklist (/shop), the Annual inspection due group, from our own inspection records";
export const ANNUAL_DUE_KINDS = ["truck", "trailer"] as const;
export const MAX_ANNUAL_DUE_ROWS = 50;

export interface AssistantAnnualDueInput {
  kind?: unknown;
}

export async function assistantAnnualDue(admin: SupabaseClient, orgId: string, input: AssistantAnnualDueInput, now: Date = new Date()): Promise<unknown> {
  const rows = await readAnnualDue(admin, orgId, now);
  if ("error" in rows) throw new Error(rows.error.message);
  // The page's kind for the asked one, by the link contract's mapping, so the answer and the link narrow alike.
  const kind = annualDuePageKind(input.kind);
  const units = rows
    .filter((r) => !kind || r.subjectType === kind)
    .map((r) => ({ unit: r.unitNumber, kind: r.subjectType === "tractor" ? "truck" : "trailer", expires_on: r.expiresOn, days_remaining: r.daysRemaining }));
  const overdue = units.filter((u) => u.days_remaining < 0);
  const dueSoon = units.filter((u) => u.days_remaining >= 0);
  return {
    source: ANNUAL_DUE_SOURCE,
    // F21 R4b: the Shop page opened on its Annual due tab, narrowed to the asked kind (its own contract).
    // `askData` lifts it off before the model sees the result (D-AI8).
    link: { surfaceKey: ASSISTANT_TOOL_PAGE.annual_inspections_due, query: shopAnnualDueToQuery({ kind: input.kind }) },
    warning_window_days: INSPECTION_EXPIRY_WARNING_DAYS,
    overdue_count: overdue.length,
    due_soon_count: dueSoon.length,
    // The reader's own order: overdue first, then soonest.
    units: units.slice(0, MAX_ANNUAL_DUE_ROWS),
    ...(units.length > MAX_ANNUAL_DUE_ROWS ? { units_note: `${MAX_ANNUAL_DUE_ROWS} of ${units.length} units listed, overdue first.` } : {}),
    not_included:
      "Units with no recorded annual inspection are not on this list, and FleetPal's own dates are not used (the " +
      "'Dates FleetPal disagrees on' page). 'Nothing due' does not mean every unit has been inspected.",
  };
}

// ── AIN-1 (D-AIN3, F21 D-AI2): the assistant's capability for this read, declared beside it ──────────
// The words the model is shown and the Zod its arguments are parsed with; the wire schema is derived
// (`lib/assistantCapability.ts`). Moved verbatim from `insights/askTools.ts`, where it was hand-written.
export const annualDueCapability = assistantCapability({
  name: "annual_inspections_due",
  description:
    "Trucks and trailers whose annual (§396.17) inspection is overdue or due within the warning window, from our own " +
      "inspection records: each unit with its expiry date and days remaining, overdue first. kind narrows to trucks or " +
      "trailers. ALWAYS say not_included: a unit with no recorded inspection is not on this list.",
  input: z.object({ kind: z.enum(ANNUAL_DUE_KINDS).optional() }),
  run: (admin, orgId, input) => assistantAnnualDue(admin, orgId, input),
});
