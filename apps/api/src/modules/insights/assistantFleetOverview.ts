import type { SupabaseClient } from "@supabase/supabase-js";
import { ASSISTANT_REPORT_PERIODS, ASSISTANT_TOOL_PAGE, organizationTimezone, resolveAssistantRange, todayInZone, type RiskRow } from "@silvicom/shared";
import { z } from "zod";
import { assistantCapability } from "../../lib/assistantCapability.js";
import { readDashboardSummary } from "./dashboardSummary.js";

/**
 * The Dashboard's fleet figures, asked in words (AIN-2, D-AIN4: an AI figure is a page's figure).
 *
 * ── WHAT THIS REPLACES ────────────────────────────────────────────────────────────────────────────
 * `top_risk` and `telematics_coverage` counted raw tables in `askData.ts` with their own definitions:
 * top_risk ranked fills flagged high/critical INSIDE the asked window, while the Dashboard ranks OPEN
 * CASES NOW across every rule (0347's `veh_risk`/`drv_risk`); coverage divided every fill by UTC
 * instants, while the Dashboard counts canonical fills on carrier business days. Two answers to one
 * question. This reads `readDashboardSummary` — the one function `GET /api/dashboard` serves the page
 * from — so the assistant's figure is the Dashboard's by construction.
 *
 * ── NO MONEY, ON PURPOSE ──────────────────────────────────────────────────────────────────────────
 * The Dashboard shows dollars only to a caller with `accounting` (Q-LM-F1, `moneyGate.ts`), and the
 * capability does not know its caller. So it returns none: spend and gallons stay `fuel_report`'s (the
 * Fuel costs page, which Q-AI12 (b) opened to every fuel viewer). A dispatcher is never told a figure
 * their own Dashboard hides from them.
 *
 * ── TWO KINDS OF FIGURE, AND THE ANSWER MUST SAY WHICH ────────────────────────────────────────────
 * Cases are CURRENT STATE (open or investigating right now, every rule, no date window) — the window
 * applies to coverage and declines only. The description tells the model so, because "alerts in the
 * last 30 days" answered with open cases now is right only when it says so.
 */

export const FLEET_OVERVIEW_SOURCE = "Dashboard (/), the same figures its tiles show for this window";

const risk = (rows: RiskRow[]) => rows.map((r) => ({ name: r.label, open_cases: r.anomalyCount, critical: r.criticalCount }));

export async function assistantFleetOverview(
  admin: SupabaseClient,
  orgId: string,
  input: { period?: string; days?: number; from?: string; to?: string },
  now: Date = new Date(),
): Promise<unknown> {
  const { data: org } = await admin.from("organizations").select("operating_hours").eq("id", orgId).maybeSingle();
  const timezone = organizationTimezone((org as { operating_hours?: object | null } | null)?.operating_hours);
  const range = resolveAssistantRange(input, todayInZone(now, timezone));
  if (!range.ok) return { error: range.error };
  const s = await readDashboardSummary(admin, orgId, range.from, range.to);
  return {
    source: FLEET_OVERVIEW_SOURCE,
    window: { from: range.from, to: range.to, label: range.label },
    open_cases_now: {
      note: "Open or under investigation right now, every rule — not limited to the window.",
      total: s.openAnomalies,
      by_severity: s.anomaliesBySeverity,
      top_trucks: risk(s.topVehiclesByRisk),
      top_drivers: risk(s.topDriversByRisk),
    },
    telematics_coverage_pct_in_window: s.coveragePct,
    telematics_coverage_pct_all_time: s.allTimeCoveragePct,
    declined_card_attempts_in_window: s.declinedCount,
    idle_hours_in_window: s.idleHours,
    // The Dashboard keeps its range in the page, not the URL: the link opens it on its default window.
    link: { surfaceKey: ASSISTANT_TOOL_PAGE.fleet_overview, query: {} },
  };
}

export const fleetOverviewCapability = assistantCapability({
  name: "fleet_overview",
  description:
    "The Dashboard's fleet figures: theft cases OPEN RIGHT NOW (every rule, not limited to the period) in total and by " +
    "severity, the top 5 trucks and top 5 drivers by open cases (critical first); and for the period: the share of fills " +
    "corroborated by Samsara telematics (and the all-time share), declined card attempts, and idle hours. Use for " +
    "'how many open alerts', 'which trucks or drivers have the most flagged fills', telematics coverage, or a fleet " +
    "overview. ALWAYS say that case counts are open now, not counted inside the period. No dollars here: fuel spend " +
    "is fuel_report's.",
  input: z.object({
    period: z.enum(ASSISTANT_REPORT_PERIODS).describe("Calendar period on the carrier's clock (default last 30 days). Ignored when from/to are given.").optional(),
    days: z.number().int().describe("Only for period=last_n_days (default 30).").optional(),
    from: z.string().describe("First day, YYYY-MM-DD (with to).").optional(),
    to: z.string().describe("Last day, YYYY-MM-DD, inclusive.").optional(),
  }),
  run: (admin, orgId, input) => assistantFleetOverview(admin, orgId, input),
});
