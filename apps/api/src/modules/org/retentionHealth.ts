import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../env.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { RETENTION_RULES } from "./dataRetentionPolicy.js";
import type { RetentionRule } from "./dataRetentionRule.js";

/**
 * Whether the purge of every `mustKeepUp` table is keeping up — read from the table, not from the purge
 * (DISPATCH-WORKERS-PLAN DSW-F0, D-DSW75: "a health check that the oldest posting is not older than its retention
 * — because a purge that falls behind is a breach of the source's terms, not only bloat").
 *
 * The purge's own record cannot answer it: a tier that never ran, a job that failed before the table, and a run
 * that hit its time budget all leave rows behind, and only the first is visible on Data & Sync. So this reads the
 * oldest row of each such table, across every carrier, and calls it `behind` when it is older than the window
 * plus the time the daily tier may take to come round. Published on `/api/version` (folded into `ok`) and paged by
 * scripts/platform-health.mjs, as the database's own maintenance is (lib/maintenanceHealth.ts).
 *
 * Across carriers on purpose: the question is the platform's, like the maintenance job's, and the answer names a
 * table and a state — no carrier, no count, no time from any carrier's rows.
 */

/** The daily tier's interval (samsaraScheduler.ts `startRetentionTier`, 24 h) plus an hour for its start delay
 *  after a deploy (10 min) and the run itself. A row may be this much older than its window before it is late. */
export const RETENTION_GRACE_MS = 25 * 3_600_000;

/** `none` — no table carries the flag yet (healthy; zero reads as zero, never as a vacuous `ok`).
 *  `unknown` — a table could not be read: "I could not check" is never "all good". */
export type RetentionState = "ok" | "behind" | "none" | "unknown";

export interface RetentionHealth {
  state: RetentionState;
  /** Each `mustKeepUp` table and its own state. */
  tables: { table: string; state: Exclude<RetentionState, "none"> }[];
}

export function retentionHealthy(state: RetentionState): boolean {
  return state === "ok" || state === "none";
}

/** Pure: one table's state from its oldest row's time (null = the table is empty). */
export function tableState(rule: RetentionRule, oldest: string | null, nowMs: number): "ok" | "behind" {
  if (oldest === null) return "ok";
  return nowMs - Date.parse(oldest) > rule.keepDays * 86_400_000 + RETENTION_GRACE_MS ? "behind" : "ok";
}

/** Pure: the published verdict. `unknown` outranks `behind` only where nothing is known to be behind. */
export function foldRetention(tables: RetentionHealth["tables"]): RetentionHealth {
  if (tables.length === 0) return { state: "none", tables };
  if (tables.some((t) => t.state === "behind")) return { state: "behind", tables };
  if (tables.some((t) => t.state === "unknown")) return { state: "unknown", tables };
  return { state: "ok", tables };
}

/** The oldest row's time for one rule, with the rule's own filter; null when the table is empty. Throws when the
 *  table cannot be read. */
async function oldestRow(admin: SupabaseClient, rule: RetentionRule): Promise<string | null> {
  let q = admin
    .from(rule.table)
    .select(rule.timeColumn)
    .not(rule.timeColumn, "is", null)
    .order(rule.timeColumn, { ascending: true })
    .limit(1);
  if (rule.onlyWhenIn) q = q.in(rule.onlyWhenIn.column, rule.onlyWhenIn.values);
  const { data, error } = await q;
  if (error) throw new Error(`${rule.table}: ${error.message}`);
  return (data?.[0] as Record<string, string> | undefined)?.[rule.timeColumn] ?? null;
}

/** `/api/version` is public and unauthenticated; the same 30-second cache as the maintenance read. */
const CACHE_TTL_MS = 30_000;
let cache: { at: number; value: RetentionHealth } | null = null;

export function resetRetentionHealthCache(): void {
  cache = null;
}

export async function getRetentionHealth(
  env: Env,
  now = Date.now(),
  rules: readonly RetentionRule[] = RETENTION_RULES,
  admin: () => SupabaseClient = () => getSupabaseAdmin(env),
): Promise<RetentionHealth> {
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.value;
  const tables: RetentionHealth["tables"] = [];
  for (const rule of rules.filter((r) => r.mustKeepUp)) {
    try {
      tables.push({ table: rule.table, state: tableState(rule, await oldestRow(admin(), rule), now) });
    } catch {
      tables.push({ table: rule.table, state: "unknown" }); // Supabase unconfigured or the read failed
    }
  }
  const value = foldRetention(tables);
  cache = { at: now, value };
  return value;
}
