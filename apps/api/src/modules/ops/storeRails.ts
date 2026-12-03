// The engine rails' reads and writes (OPERATIONS-ORCHESTRATOR-PLAN D-ORC38–D-ORC40, ORC-K6), beside store.ts
// so `supabaseOpsStore` stays inside its function budget. Same rules as store.ts: only this module names an
// `ops_*` table, and every read and write names its org — except `readHarmCasesDue`, the tick's sweep across
// every org, which carries each row's own org onward (as `ops_claim_runs` does for runs).
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPaged, fetchAllPagedIn, type OpsActionStatus } from "@silvicom/shared";
import type { OpsActCounts, OpsHarmCaseDue, OpsRunRow } from "./store.js";

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`ops store: ${what} failed: ${error?.message ?? "no data"}`);
};

// Every list read here pages to the end (audit 2026-12-03, defect 4): a `.limit(n)` returns n rows and says nothing
// about the rest, and each of these lists decides something — which pending actions a run cancels, what the limits
// count, which harms get their urgent case. A row past a silent cap is an action never cancelled, a limit counted
// short, a harm with no case. Stable order (created_at or id) so no row is skipped or read twice across pages.

/** 0704 `ops_defer_action`: pending with its not-before, or expired past `maxDeferMin`. */
export async function deferAction(admin: SupabaseClient, orgId: string, actionId: string, until: string, reason: string, maxDeferMin: number): Promise<OpsActionStatus> {
  const { data, error } = await admin.rpc("ops_defer_action", { p_org: orgId, p_action: actionId, p_until: until, p_reason: reason, p_max_defer_min: maxDeferMin });
  if (error) fail("ops_defer_action", error);
  return data as OpsActionStatus;
}

export async function readPendingActions(admin: SupabaseClient, orgId: string, run: OpsRunRow): Promise<string[]> {
  const rows = await fetchAllPaged<{ id: string }>((from, to) =>
    admin.from("ops_actions").select("id").eq("org_id", orgId).eq("run_id", run.id).eq("status", "pending").order("id", { ascending: true }).range(from, to),
  ).catch((e: Error) => fail("pending actions", e));
  return rows.map((r) => r.id);
}

type PreparedStep = { run_id: string; run_created_at: string; step_key: string; action_id: string | null; detail: { driverId?: string | null } | null; created_at: string };

/** The `awaiting_confirm` steps since `since` whose action is still pending, each with whether a person approved it. */
async function pendingPrepared(admin: SupabaseClient, orgId: string, playbookKey: string, since: string, driverId: string | null): Promise<Array<PreparedStep & { approved: boolean }>> {
  const all = await fetchAllPaged<PreparedStep>((from, to) => {
    let q = admin
      .from("ops_playbook_steps")
      .select("run_id, run_created_at, step_key, action_id, detail, created_at")
      .eq("org_id", orgId)
      .eq("kind", "act")
      .eq("outcome", "awaiting_confirm")
      .gte("created_at", since)
      .eq("detail->>playbook", playbookKey);
    if (driverId) q = q.eq("detail->>driverId", driverId);
    return q.order("created_at", { ascending: true }).order("id", { ascending: true }).range(from, to);
  }).catch((e: Error) => fail("prepared acts", e));
  const steps = all.filter((s) => s.action_id);
  if (steps.length === 0) return [];
  const acts = await fetchAllPagedIn<{ id: string; approved_by: string | null }>(steps.map((s) => s.action_id!), (ids) => (from, to) =>
    admin.from("ops_actions").select("id, approved_by").eq("org_id", orgId).eq("status", "pending").in("id", [...ids]).order("id", { ascending: true }).range(from, to),
  ).catch((e: Error) => fail("prepared actions", e));
  const pending = new Map(acts.map((a) => [a.id, a.approved_by !== null]));
  return steps.filter((s) => pending.has(s.action_id!)).map((s) => ({ ...s, approved: pending.get(s.action_id!)! }));
}

/** D-ORC39: the confirmed acts still waiting to run, as act-step rows `recentActs` folds in under the decision's key. */
export async function approvedPendingActs(admin: SupabaseClient, orgId: string, playbookKey: string, since: string): Promise<PreparedStep[]> {
  return (await pendingPrepared(admin, orgId, playbookKey, since, null)).filter((s) => s.approved);
}

export async function countActs(admin: SupabaseClient, orgId: string, playbookKey: string, since: string, driverId: string | null): Promise<OpsActCounts> {
  let q = admin
    .from("ops_playbook_steps")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .eq("kind", "act")
    .eq("outcome", "acted")
    .gte("created_at", since)
    .eq("detail->>playbook", playbookKey);
  if (driverId) q = q.eq("detail->>driverId", driverId);
  const [{ count, error }, prepared] = await Promise.all([q, pendingPrepared(admin, orgId, playbookKey, since, driverId)]);
  if (error) fail("count acts", error);
  const approved = prepared.filter((p) => p.approved).length;
  return { acted: count ?? 0, approvedPending: approved, unapprovedPending: prepared.length - approved };
}

/**
 * Harmful sends flagged since `since` with no engine case yet (ORC-K6). The case's action key is derived from
 * the flagged action — `run:<run>:case_<kind>:<attempt>` — so "no case yet" is "no such action", read in one
 * query, and the tick asks `followups.open_case` only for what is due: idle ticks cost one read of an empty set.
 */
export async function readHarmCasesDue(admin: SupabaseClient, since: string): Promise<OpsHarmCaseDue[]> {
  // Paged to the end, not the first 500: those are the OLDEST flags, already cased after the first sweep, so a cap
  // here would have hidden every newer harm behind them for the rest of the lookback.
  const flags = await fetchAllPaged<{ org_id: string; action_id: string; created_at: string }>((from, to) =>
    admin
      .from("ops_action_events")
      .select("org_id, action_id, created_at")
      .eq("event", "harm_flagged")
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  ).catch((e: Error) => fail("harm flags", e));
  if (flags.length === 0) return [];
  // Every read after the sweep is bounded by the orgs the flags name, so no row of another org is ever joined.
  const orgs = [...new Set(flags.map((f) => f.org_id))];
  type Act = { id: string; org_id: string; run_id: string; run_created_at: string; attempt: number };
  const acts = await fetchAllPagedIn<Act>([...new Set(flags.map((f) => f.action_id))], (ids) => (from, to) =>
    admin.from("ops_actions").select("id, org_id, run_id, run_created_at, attempt").in("org_id", orgs).in("id", [...ids]).order("id", { ascending: true }).range(from, to),
  ).catch((e: Error) => fail("harm flags' actions", e));
  const actions = new Map(acts.map((a) => [a.id, a]));
  // The breaker's own record of which send lowered which playbook (0703 `ops_trip_breaker`'s evidence).
  const trips = await fetchAllPagedIn<{ evidence: { breaker?: { actionId?: string } } | null }>(orgs, (ids) => (from, to) =>
    admin.from("ops_promotions").select("evidence").in("org_id", [...ids]).eq("decided_as", "policy:ops-breaker").gte("created_at", since).order("id", { ascending: true }).range(from, to),
  ).catch((e: Error) => fail("breaker trips", e));
  const tripped = new Set(trips.map((t) => t.evidence?.breaker?.actionId).filter(Boolean));
  const runIds = [...new Set([...actions.values()].map((a) => a.run_id))];
  const oldest = [...actions.values()].reduce((m, a) => (a.run_created_at < m ? a.run_created_at : m), [...actions.values()][0]?.run_created_at ?? since);
  const runs = await fetchAllPagedIn<OpsRunRow>(runIds, (ids) => (from, to) =>
    admin.from("ops_playbook_runs").select("*").in("org_id", orgs).in("id", [...ids]).gte("created_at", oldest).order("id", { ascending: true }).range(from, to),
  ).catch((e: Error) => fail("harm flags' runs", e));
  const runById = new Map(runs.map((r) => [r.id, r]));
  const due: OpsHarmCaseDue[] = [];
  const seen = new Set<string>();
  for (const f of flags) {
    const a = actions.get(f.action_id);
    const run = a ? runById.get(a.run_id) : undefined;
    if (!a || !run || a.org_id !== f.org_id) continue;
    const kind = tripped.has(a.id) ? "breaker_tripped" : "harmful_send";
    const key = `run:${run.id}:case_${kind}:${a.attempt}`;
    if (seen.has(key)) continue;
    seen.add(key);
    due.push({ run, actionId: a.id, attempt: a.attempt, kind, flaggedAt: f.created_at });
  }
  if (due.length === 0) return [];
  const opened = await fetchAllPagedIn<{ org_id: string; idempotency_key: string }>([...seen], (keys) => (from, to) =>
    admin.from("ops_actions").select("org_id, idempotency_key").in("org_id", orgs).in("idempotency_key", [...keys]).order("idempotency_key", { ascending: true }).range(from, to),
  ).catch((e: Error) => fail("engine cases opened", e));
  const done = new Set(opened.map((o) => `${o.org_id}|${o.idempotency_key}`));
  return due.filter((d) => !done.has(`${d.run.org_id}|run:${d.run.id}:case_${d.kind}:${d.attempt}`));
}
