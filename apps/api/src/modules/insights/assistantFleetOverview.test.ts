import { describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";

/**
 * `fleet_overview` (AIN-2): the Dashboard's own read, on the carrier's calendar, and never its money.
 */
const readDashboardSummary = vi.hoisted(() => vi.fn());
vi.mock("./dashboardSummary.js", () => ({ readDashboardSummary }));
const { assistantFleetOverview } = await import("./assistantFleetOverview.js");

const SUMMARY = {
  totalSpend: 412_380, totalGallons: 108_900, reeferSpend: 9_100, movingSpend: 380_000, idleCostUsd: 8_210,
  openAnomalies: 7, anomaliesBySeverity: { critical: 2, high: 3, medium: 2, low: 0 },
  topVehiclesByRisk: [{ id: "v1", label: "748", anomalyCount: 3, criticalCount: 1 }],
  topDriversByRisk: [{ id: "d1", label: "Ana Diaz", anomalyCount: 2, criticalCount: 1 }],
  idleHours: 412, coveragePct: 93, allTimeCoveragePct: 88, declinedCount: 14, spendTrend: [],
};
const rec = () => createSupabaseRecorder({ tables: { organizations: [{ operating_hours: { tz: "America/Chicago" } }] } });

describe("assistantFleetOverview", () => {
  it("reads the Dashboard's summary for the carrier's calendar days and says cases are open now", async () => {
    readDashboardSummary.mockResolvedValueOnce(SUMMARY);
    // 22:00 Central on 10/31 is still October for the carrier, though UTC has moved to 11/01.
    const out = (await assistantFleetOverview(rec().client, "org-1", { period: "this_month" }, new Date("2026-11-01T03:00:00Z"))) as { window: object; open_cases_now: { total: number; note: string; top_trucks: unknown[]; top_drivers: unknown[] }; link: unknown };
    expect(readDashboardSummary).toHaveBeenCalledWith(expect.anything(), "org-1", "2026-10-01", "2026-10-31");
    expect(out.window).toMatchObject({ from: "2026-10-01", to: "2026-10-31" });
    expect(out.open_cases_now).toMatchObject({ total: 7, by_severity: { critical: 2, high: 3 } });
    expect(out.open_cases_now.note).toMatch(/right now/);
    expect(out.open_cases_now.top_trucks).toEqual([{ name: "748", open_cases: 3, critical: 1 }]);
    expect(out.open_cases_now.top_drivers).toEqual([{ name: "Ana Diaz", open_cases: 2, critical: 1 }]);
    expect(out).toMatchObject({ telematics_coverage_pct_in_window: 93, telematics_coverage_pct_all_time: 88, declined_card_attempts_in_window: 14, idle_hours_in_window: 412 });
    expect(out.link).toEqual({ surfaceKey: "dashboard", query: {} });
  });

  it("carries none of the Dashboard's dollars (Q-LM-F1: they are accounting's)", async () => {
    readDashboardSummary.mockResolvedValueOnce(SUMMARY);
    const out = await assistantFleetOverview(rec().client, "org-1", {});
    const text = JSON.stringify(out);
    for (const dollars of ["412380", "9100", "380000", "8210"]) expect(text).not.toContain(dollars);
    expect(text).not.toMatch(/spend|cost|usd/i);
  });

  it("refuses an impossible window in words, before reading anything", async () => {
    const out = await assistantFleetOverview(rec().client, "org-1", { from: "2026-10-31", to: "2026-10-01" });
    expect(out).toEqual({ error: expect.any(String) });
    expect(readDashboardSummary).toHaveBeenCalledTimes(2);
  });
});
