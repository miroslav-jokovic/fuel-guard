import { ASSISTANT_TOOL_PAGE } from "./assistantContract.js";
import { ASSISTANT_DATASETS } from "./assistantDatasets.js";
import { SURFACES } from "./surfaceCatalogue.js";

/**
 * Which pages Ask 360 can answer questions about, and which it cannot yet (D-AIN14, owner 2026-12-07).
 *
 * ── WHY A LEDGER ─────────────────────────────────────────────────────────────────────────────────
 * The owner: "update this feature to be able to respond to any question based on role and permission; admin
 * should be able to ask any question". WHO may ask about WHAT is already derived, never listed: every
 * dataset and page tool is gated by its page (`assistantDatasetsFor`, `callerMayUseTool`), and the admin
 * reaches every page, so the admin reaches every answer there is. What stopped "any question" on
 * 2026-12-07 ("what is fuel level for 848") was not a permission — it was a page with no dataset behind it.
 * So "any question" is a COVERAGE target, and this file makes it countable: each page in the sidebar is
 * answered (DERIVED below from the tools and datasets that name it), or it is a gap written here with what
 * would answer it, or it holds no records to ask about.
 *
 * ── HOW IT MOVES ─────────────────────────────────────────────────────────────────────────────────
 * Add a dataset for a gap's page and delete the gap's line: "a page that is answered is not also a gap"
 * fails until you do, and "every page is answered, a gap, or holds no records" fails when a new page
 * ships with no line. Gaps may only shrink by being answered; the order to close them is the plan's
 * (`docs/plans/architecture/AI-NATIVE-PLATFORM-PLAN.md`, D-AIN14).
 */

/** Pages whose records Ask 360 cannot query yet, and what answers them. A dataset closes each one. */
export const ASSISTANT_COVERAGE_GAPS: Readonly<Record<string, string>> = {
  "fuel.log": "Fills are fuel_fills; the log's risk, odometer and Samsara-match columns are in no dataset.",
  "fuel.invoices": "Pilot invoices and their lines: no dataset.",
  "fuel.exceptions": "Fuel problems (card, unmatched, odometer): open_view opens the page, no dataset counts them.",
  "dispatch.messages": "Driver messages (SMS + app): no dataset.",
  "dispatch.assignments": "Dispatch board (open loads, needs-a-load, home time): only fleet_now's positions.",
  "dispatch.truck-stops": "Truck stops catalogue: no dataset.",
  "dispatch.lumper-cases": "Lumper fee cases: no dataset.",
  "dispatch.broker-mail": "Unanswered broker mail: no dataset.",
  "dispatch.route-follow-ups": "Out-of-route follow-ups: no dataset.",
  "safety.follow-ups": "Safety follow-ups desk: no dataset.",
  "safety.driver-performance": "Driver scores: the legacy driver_performance tool answers one shape; no dataset.",
  "safety.drug-alcohol": "Drug & alcohol program: test results are sensitive; needs an owner ruling on what may be counted.",
  "safety.training": "Safety training assignments and quiz results: no dataset.",
  "safety.carrier-records": "Carrier records (MCS-150, insurance, authority): no dataset.",
  "safety.hazmat-review": "Hazmat load reviews: no dataset.",
  "ads.overview": "Recruiting ads spend and results: no dataset.",
  "fleet.trailers": "Trailers (type, reefer, annual, tire/air facts): no dataset.",
  "fleet.odometer": "Odometer mismatches: the legacy odometer_accuracy tool answers one shape; no dataset.",
  "finance.billing": "Billing: no dataset.",
  "finance.tolls": "Tolls per truck: no dataset.",
  "maintenance.assets": "Shop assets: no dataset.",
  "maintenance.inspections": "Shop inspections and defects: only annual_inspections_due.",
  "maintenance.follow-ups": "Maintenance follow-ups (fault codes, PM): no dataset.",
  "maintenance.parts": "Parts inventory: no dataset.",
  "maintenance.inspectors": "Qualified inspectors: no dataset.",
  "maintenance.devices": "Telematics devices: no dataset.",
  "admin.users": "Users and their roles: no dataset.",
  "admin.settings.audit": "Audit log (who changed what): no dataset.",
  "admin.coverage": "Detection coverage per truck: no dataset.",
  "admin.reefer-coverage": "Reefer sensor coverage: no dataset.",
  "admin.recall-audit": "Recall audit: no dataset.",
  chat: "Office chat: conversations are people's words, not records to report on; needs an owner ruling.",
  notes: "Unit notes on drivers, trucks and trailers: no dataset.",
};

/** Pages that hold no records of their own to ask about: a tool, a setting or a door. */
export const ASSISTANT_NO_RECORDS: Readonly<Record<string, string>> = {
  "ask-ai": "Ask 360 itself.",
  "safety.placard-calculator": "A calculator: answers a load you type, holds no records.",
  "dispatch.fuel-planning": "A planner run per load, not a record set.",
  "admin.settings": "The settings directory.",
  "admin.reports": "Report scheduler settings.",
  "admin.recruiting": "Recruiting settings.",
  "admin.recruiting.ads": "Ads settings.",
  "maintenance.follow-ups.rules": "Follow-up rule settings.",
  "chat.compliance": "Chat retention settings.",
  "chat.teams": "Chat team settings.",
};

/** A sidebar page: no parent (a detail screen is its list's), not a setting screen (`admin.settings.*` but audit). */
export const assistantCoveragePages = (): string[] =>
  SURFACES.filter((s) => !s.parent)
    .map((s) => s.key)
    .filter((k) => !k.startsWith("admin.settings.") || k === "admin.settings.audit");

/** Pages Ask 360 answers about, derived from the page tools and the datasets that name them. */
export function assistantAnsweredPages(): string[] {
  const pages = new Set<string>();
  for (const p of Object.values(ASSISTANT_TOOL_PAGE)) if (p) pages.add(p);
  for (const d of Object.values(ASSISTANT_DATASETS)) pages.add(d.surfaceKey);
  return assistantCoveragePages().filter((k) => pages.has(k));
}
