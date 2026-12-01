import { dayRangeInstants } from "./calendarDay.js";
import { detectionEpochOrFilter } from "./detectionEpoch.js";

/**
 * Which cases the Fuel alerts list holds (`/anomalies`) — ONE definition for the page and for Ask 360's
 * `alerts` dataset (AI-NATIVE-PLATFORM-PLAN Q-AIN14 (a), owner 2026-12-01).
 *
 * ── WHY IT MOVED HERE ────────────────────────────────────────────────────────────────────────────
 * Until 2026-12-01 these rules lived only in the browser (`apps/web/src/features/anomalies/useAnomalies.ts`),
 * because the page reads `anomalies` through RLS. A server reader answering "how many alerts per rule" had
 * either to restate them — a second source of truth with a delay fuse (CLAUDE.md "No workarounds") — or go
 * without. So the rules are a builder over a PostgREST query that both call: the page with the browser's
 * client, the API with the service role (and its own `org_id` filter, which RLS gives the page).
 *
 * ── THE RULES ────────────────────────────────────────────────────────────────────────────────────
 * · A `superseded` case (a rescore replaced it) is never listed unless that status is asked for by name.
 * · Cases before the carrier's detection start date are not listed (D-CF9, 0439), except one still
 *   being investigated (`detectionEpochOrFilter`, the shared rule).
 * · Reefer-axis cases are their own tab (`reefer: "only"`) and are left off the main list (`"exclude"`):
 *   mostly false until the McLeod reefer-load feed lands. A reader counting every case asks `"any"`.
 * · A date window is of the FUELING time, in the carrier's zone (D-PREC5 case 2): the picked calendar days
 *   become instants with `dayRangeInstants`, the day after `to` exclusive — never detection time, which a
 *   rebuild resets to today.
 *
 * Pure: it adds filters to the query it is given; ordering, paging and the page's 500-row cap stay the caller's.
 */
export interface FuelAlertsListFilters {
  /** One status; absent = every status but `superseded`. */
  status?: string;
  severity?: string;
  /** Vehicle ids; absent or empty = the whole fleet. */
  vehicleIds?: readonly string[];
  ruleId?: string;
  reefer: "only" | "exclude" | "any";
  /** Calendar days, YYYY-MM-DD, of the fueling — in `zone`. */
  from?: string;
  to?: string;
  zone: string;
  /** The org's detection start date (`organizations.detection_epoch`), or null for none. */
  epoch: string | null;
}

/** The PostgREST filter methods the rules use; a Supabase query builder over `anomalies` has them all. */
export interface FuelAlertsQuery<Q> {
  eq(column: string, value: string): Q;
  neq(column: string, value: string): Q;
  in(column: string, values: readonly string[]): Q;
  contains(column: string, value: Record<string, unknown>): Q;
  not(column: string, operator: string, value: string): Q;
  gte(column: string, value: string): Q;
  lt(column: string, value: string): Q;
  or(filters: string): Q;
}

export function applyFuelAlertsList<Q extends FuelAlertsQuery<Q>>(query: Q, f: FuelAlertsListFilters): Q {
  let q = f.status ? query.eq("status", f.status) : query.neq("status", "superseded");
  const epoch = detectionEpochOrFilter(f.epoch);
  if (epoch) q = q.or(epoch);
  if (f.severity) q = q.eq("severity", f.severity);
  if (f.vehicleIds?.length) q = q.in("vehicle_id", f.vehicleIds);
  if (f.ruleId) q = q.eq("rule_id", f.ruleId);
  if (f.reefer === "only") q = q.contains("evidence", { axes: ["reefer"] });
  else if (f.reefer === "exclude") q = q.not("evidence", "cs", '{"axes":["reefer"]}');
  if (f.from || f.to) {
    const { start, endExclusive } = dayRangeInstants(f.from ?? f.to!, f.to ?? f.from!, f.zone);
    if (f.from) q = q.gte("fueled_at", start);
    // `.lt` against the day AFTER `to`, never `.lte` against a T23:59:59 that drops a second.
    if (f.to) q = q.lt("fueled_at", endExclusive);
  }
  return q;
}

/** Is this case on the reefer tab? The same test the `"only"`/`"exclude"` filters make, for a row already read. */
export function isReeferAlert(evidence: unknown): boolean {
  const axes = (evidence as { axes?: unknown } | null)?.axes;
  return Array.isArray(axes) && axes.includes("reefer");
}

const SEVERITY_RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };

/** The list's order: severity first, then the newest fueling (or detection, when the fill time is unknown). */
export function compareFuelAlerts(
  a: { severity: string; fueled_at?: string | null; created_at: string },
  b: { severity: string; fueled_at?: string | null; created_at: string },
): number {
  const when = (x: typeof a) => +new Date(x.fueled_at ?? x.created_at);
  return (SEVERITY_RANK[b.severity] ?? 0) - (SEVERITY_RANK[a.severity] ?? 0) || when(b) - when(a);
}
