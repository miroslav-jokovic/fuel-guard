import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { assistantCapability } from "../../lib/assistantCapability.js";
import { ASSISTANT_REPORT_PERIODS } from "@silvicom/shared";
import {
  ASSISTANT_TOOL_PAGE,
  assistantMonthsIn,
  idlingToQuery,
  assistantPreviousRange,
  assistantWeeksIn,
  organizationTimezone,
  resolveAssistantRange,
  todayInZone,
  type AssistantRangeInput,
  type FleetIdleVerdict,
} from "@silvicom/shared";
import { readFleetIdleVerdict, readIdleBreakdown, readIdleDriverBoard } from "./fuelIdleVerdict.js";

/**
 * The assistant's `idle_report` tool (F21 R6b, 2026-11-10): the Idling page's fleet verdict, asked
 * in words, for calendar periods and week over week.
 *
 * ── WHY IT EXISTS, MEASURED ───────────────────────────────────────────────────────────────────────
 * Week-over-week idling was asked on 07/29 and 08/04 and could not be answered. `idling_summary`
 * takes "the last N days back from this instant, in UTC", has no buckets, and sums `idle_events`
 * cost, which is every idle minute priced. The Idling page's headline is different: avoidable idle,
 * counted only on trucks with no APU or optimized idle and enough coverage to judge, priced on each
 * day's fuel price (`docs/plans/IDLE-AVOIDABLE-HOS.md`). An answer that reports the first figure
 * beside a page showing the second disagrees with it by the whole APU fleet.
 *
 * ── WHY IT CALLS `readFleetIdleVerdict` AND NOTHING ELSE ─────────────────────────────────────────
 * `readFleetIdleVerdict` makes the page's own three reads (rollup days, in-service trucks, day
 * prices) and the page's cost basis, then runs `computeIdleBreakdown`, the same pure function
 * `useIdleBreakdown` runs in the browser. So each window's figures are the page's figures for those
 * days, by construction. This file renames fields and decides CALENDAR only: which days a week or a
 * month is, on the carrier's clock (`assistantPeriods.ts`), and the previous window of equal length.
 * It never adds one week's hours to another; a period total is its own verdict read.
 *
 * ORG-SCOPED: the service role bypasses RLS. `readFleetIdleVerdict` filters `org_id` on every read;
 * the timezone lookup here does too.
 */

/** Buckets per answer. A half-year of weeks or a year of months; each is one verdict read. */
const MAX_WEEKS = 26;
const MAX_MONTHS = 12;
/** Reads in flight at once. Each verdict reads the range's rollup rows; the database is small. */
const CONCURRENCY = 2;

export const IDLE_SOURCE = "Idling page (/idling), the same fleet figures that page shows for these days";

export interface AssistantIdleInput extends AssistantRangeInput {
  by?: unknown;
  rank_by?: unknown;
  limit?: unknown;
}

/** Rows per by=truck / by=driver answer: the page's own ranking, cut to the worst N. */
const DEFAULT_RANK_ROWS = 10;
const MAX_RANK_ROWS = 25;

const rankRows = <T extends { avoidableUsd: number; avoidableH: number; idleH: number }>(rows: T[], rankBy: unknown, limit: unknown): T[] => {
  const n = Math.min(Math.max(Number(limit) || DEFAULT_RANK_ROWS, 1), MAX_RANK_ROWS);
  // The page's order is avoidable cost first; idle hours is the same table sorted by its Idle column.
  const sorted = rankBy === "idle_hours" ? [...rows].sort((a, b) => b.idleH - a.idleH) : rows;
  return sorted.slice(0, n);
};

/**
 * by=truck and by=driver: the Idling page's Trucks and Drivers tabs for the WHOLE period (AIN-2,
 * Q-AIN8 (a)). Replaces `idling_summary`'s "worst idlers", which ranked raw `idle_events` seconds
 * priced minute by minute, APU trucks included — a figure no page showed. Rows are copied and
 * renamed from the tabs' own reads (`readIdleBreakdown`, `readIdleDriverBoard`), never recomputed.
 */
async function rankedIdle(admin: SupabaseClient, orgId: string, by: "truck" | "driver", range: { from: string; to: string }, input: AssistantIdleInput) {
  if (by === "truck") {
    const b = await readIdleBreakdown(admin, orgId, range.from, range.to);
    const rows = rankRows(b?.trucks ?? [], input.rank_by, input.limit);
    return {
      trucks_listed: b?.trucks.length ?? 0,
      by_truck: rows.map((t) => ({
        unit: t.unit,
        engine_on_hours: t.engineOnH,
        idle_hours: t.idleH,
        idle_pct_of_engine_on: t.idlePct,
        avoidable_idle_hours: t.avoidableH,
        avoidable_idle_cost: t.avoidableUsd,
        has_alternative: t.alternative,
        judged: t.confident,
      })),
    };
  }
  const board = await readIdleDriverBoard(admin, orgId, range.from, range.to);
  return {
    drivers_listed: board.length,
    by_driver: rankRows(board, input.rank_by, input.limit).map((d) => ({
      driver: d.driverName,
      engine_on_hours: d.engineOnH,
      idle_hours: d.idleH,
      idle_pct_of_engine_on: d.idlePct,
      avoidable_idle_hours: d.avoidableH,
      avoidable_idle_cost: d.avoidableUsd,
      idle_score: d.score,
    })),
  };
}

/** One window's figures, as the page shows them. Copied and renamed, never recomputed. */
function figures(from: string, to: string, v: FleetIdleVerdict | null) {
  if (!v) return { from, to, no_idle_data: true };
  return {
    from,
    to,
    engine_on_hours: v.engineOnH,
    drive_hours: v.driveH,
    idle_hours: v.idleH,
    idle_pct_of_engine_on: v.idlePct,
    // The page's headline: idling a driver could have avoided — on trucks that HAVE an APU or
    // optimized idle (a truck with no alternative is never blamed), observed long enough to judge.
    avoidable_idle_hours: v.avoidableH,
    avoidable_idle_cost: v.avoidableUsd,
    // Wider: every covered truck's idle beyond its envelope, including APU trucks.
    reducible_idle_hours: v.reducibleH,
    reducible_idle_cost: v.reducibleUsd,
    trucks_judged: v.confidentTrucks,
    trucks_total: v.totalTrucks,
    trucks_left_out_too_little_data: v.thinTrucks,
    figures_reach_through: v.throughDay,
    days_priced_at_day_price: v.avoidablePricing.pricedDays,
    days_priced_at_default_basis: v.avoidablePricing.unpricedDays,
  };
}

async function pool<T, R>(items: readonly T[], fn: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, worker));
  return out;
}

export async function assistantIdleReport(
  admin: SupabaseClient,
  orgId: string,
  input: AssistantIdleInput,
  now: Date = new Date(),
): Promise<unknown> {
  const { data: org } = await admin.from("organizations").select("operating_hours").eq("id", orgId).maybeSingle();
  const timezone = organizationTimezone((org as { operating_hours?: object | null } | null)?.operating_hours);
  const range = resolveAssistantRange(input, todayInZone(now, timezone));
  if (!range.ok) return { error: range.error };

  const by = input.by === "week" || input.by === "month" || input.by === "truck" || input.by === "driver" ? input.by : "total";
  const buckets = by === "week" ? assistantWeeksIn(range.from, range.to) : by === "month" ? assistantMonthsIn(range.from, range.to) : [];
  if (by === "week" && buckets.length > MAX_WEEKS) return { error: `by=week covers at most ${MAX_WEEKS} weeks; ${buckets.length} were asked.` };
  if (by === "month" && buckets.length > MAX_MONTHS) return { error: `by=month covers at most ${MAX_MONTHS} months; ${buckets.length} were asked.` };

  const prev = assistantPreviousRange(range.from, range.to);
  const [current, previous] = await Promise.all([
    readFleetIdleVerdict(admin, orgId, range.from, range.to),
    readFleetIdleVerdict(admin, orgId, prev.from, prev.to),
  ]);
  const result: Record<string, unknown> = {
    source: IDLE_SOURCE,
    timezone,
    period: range.label,
    // F21 R4b: the Idling page opened on THIS answer's days (its own contract), where its headline is
    // `total`. `askData` lifts it off before the model sees the result (D-AI8).
    link: {
      surfaceKey: ASSISTANT_TOOL_PAGE.idle_report,
      query: idlingToQuery(range, by === "truck" ? "trucks" : by === "driver" ? "drivers" : undefined),
    },
    total: figures(range.from, range.to, current),
    previous_period: figures(prev.from, prev.to, previous),
  };
  if (buckets.length > 1) {
    const per = await pool(buckets, (b) => readFleetIdleVerdict(admin, orgId, b.from, b.to));
    result[by === "week" ? "by_week" : "by_month"] = buckets.map((b, i) => figures(b.from, b.to, per[i]!));
    if (by === "week") result.week_note = "Weeks run Monday to Sunday; the first and last are clipped to the period.";
  }
  if (by === "truck" || by === "driver") Object.assign(result, await rankedIdle(admin, orgId, by, range, input));
  return result;
}

// ── AIN-1 (D-AIN3, F21 D-AI2): the assistant's capability for this read, declared beside it ──────────
// The words the model is shown and the Zod its arguments are parsed with; the wire schema is derived
// (`lib/assistantCapability.ts`). Moved verbatim from `insights/askTools.ts`, where it was hand-written.
export const idleReportCapability = assistantCapability({
  name: "idle_report",
  description:
    "The Idling page's figures for a calendar period: engine-on, drive and idle hours, idle % of engine-on, AVOIDABLE " +
      "idle hours and cost (idle on trucks that HAVE an APU or optimized idle, judged only when observed long enough; a " +
      "truck with no alternative is never counted; the page's headline), reducible idle (every covered truck), how many " +
      "trucks were judged or left out, and the day the figures reach through. Always includes the previous period of " +
      "equal length. by=week gives Monday-to-Sunday weeks (week over week); by=month gives calendar months; by=truck " +
      "and by=driver list the worst trucks or drivers for the period (the page's Trucks and Drivers tabs; rank_by " +
      "avoidable_cost by default, or idle_hours for 'who idled the most'). Use for idling trends, worst idlers, 'this " +
      "week vs last week', or any idle question naming a month, quarter or dates. no_idle_data means nothing was " +
      "recorded: say so, never estimate.",
  input: z.object({
    period: z.enum(ASSISTANT_REPORT_PERIODS).describe("Calendar period on the carrier's clock. Ignored when from/to are given.").optional(),
    days: z.number().int().describe("Only for period=last_n_days (default 30).").optional(),
    from: z.string().describe("First day, YYYY-MM-DD (with to).").optional(),
    to: z.string().describe("Last day, YYYY-MM-DD, inclusive.").optional(),
    by: z.enum(["total", "week", "month", "truck", "driver"]).optional(),
    rank_by: z.enum(["avoidable_cost", "idle_hours"]).describe("Only for by=truck or by=driver.").optional(),
    limit: z.number().int().describe(`Only for by=truck or by=driver: rows to list (default ${DEFAULT_RANK_ROWS}, at most ${MAX_RANK_ROWS}).`).optional(),
  }),
  run: (admin, orgId, input) => assistantIdleReport(admin, orgId, input),
});
