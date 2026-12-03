// The engine rails' reads and writes (OPERATIONS-ORCHESTRATOR-PLAN D-ORC38–D-ORC40, ORC-K6), beside store.ts
// so `supabaseOpsStore` stays inside its function budget. Same rules as store.ts: only this module names an
// `ops_*` table, and every read and write names its org — except `readHarmCasesDue`, the tick's sweep across
// every org, which carries each row's own org onward (as `ops_claim_runs` does for runs), and
// `countExpiredLeases`, a head count of the runner's own health that reads no org's data.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OpsActionStatus } from "@silvicom/shared";
import type { OpsActCounts, OpsHarmCaseDue, OpsRunRow } from "./store.js";

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`ops store: ${what} failed: ${error?.message ?? "no data"}`);
};

/** 0704 `ops_defer_action`: pending with its not-before, or expired past `maxDeferMin`. */
export async function deferAction(admin: SupabaseClient, orgId: string, actionId: string, until: string, reason: string, maxDeferMin: number): Promise<OpsActionStatus> {
  const { data, error } = await admin.rpc("ops_defer_action", { p_org: orgId, p_action: actionId, p_until: until, p_reason: reason, p_max_defer_min: maxDeferMin });
  if (error) fail("ops_defer_action", error);
  return data as OpsActionStatus;
}

export async function readPendingActions(admin: SupabaseClient, orgId: string, run: OpsRunRow): Promise<string[]> {
  const { data, error } = await admin.from("ops_actions").select("id").eq("org_id", orgId).eq("run_id", run.id).eq("status", "pending").limit(100);
  if (error) fail("pending actions", error);
  return ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
}

type PreparedStep = { run_id: string; run_created_at: string; step_key: string; action_id: string | null; detail: { driverId?: string | null } | null; created_at: string };

/** The `awaiting_confirm` steps since `since` whose action is still pending, each with whether a person approved it. */
async function pendingPrepared(admin: SupabaseClient, orgId: string, playbookKey: string, since: string, driverId: string | null): Promise<Array<PreparedStep & { approved: boolean }>> {
  let q = admin
    .from("ops_playbook_steps")
    .select("run_id, run_created_at, step_key, action_id, detail, created_at")
    .eq("org_id", orgId)
    .eq("kind", "act")
    .eq("outcome", "awaiting_confirm")
    .gte("created_at", since)
    .eq("detail->>playbook", playbookKey)
    .limit(5000);
  if (driverId) q = q.eq("detail->>driverId", driverId);
  const { data, error } = await q;
  if (error) fail("prepared acts", error);
  const steps = ((data ?? []) as PreparedStep[]).filter((s) => s.action_id);
  if (steps.length === 0) return [];
  const { data: acts, error: actsError } = await admin
    .from("ops_actions")
    .select("id, approved_by")
    .eq("org_id", orgId)
    .eq("status", "pending")
    .in("id", steps.map((s) => s.action_id!));
  if (actsError) fail("prepared actions", actsError);
  const pending = new Map(((acts ?? []) as Array<{ id: string; approved_by: string | null }>).map((a) => [a.id, a.approved_by !== null]));
  return steps.filter((s) => pending.has(s.action_id!)).map((s) => ({ ...s, approved: pending.get(s.action_id!)! }));
}

/** D-ORC39: the confirmed acts still waiting to run, as act-step rows `recentActs` folds in under the decision's key. */
export async function approvedPendingActs(admin: SupabaseClient, orgId: string, playbookKey: string, since: string): Promise<PreparedStep[]> {
  return (await pendingPrepared(admin, orgId, playbookKey, since, null)).filter((s) => s.approved);
}

/**
 * D-ORC39's count for the limits. An `acted` step whose action ended `cancelled` or `expired` is given back to the
 * day (ORC-K6): both statuses say nothing went out and never will (actionState.ts — an executor's definitive "not
 * sent", a deferral past its bound, a gate that now holds), and the run decides again on a later cycle, which
 * would otherwise count the same intention twice.
 */
export async function countActs(admin: SupabaseClient, orgId: string, playbookKey: string, since: string, driverId: string | null): Promise<OpsActCounts> {
  let q = admin
    .from("ops_playbook_steps")
    .select("action_id")
    .eq("org_id", orgId)
    .eq("kind", "act")
    .eq("outcome", "acted")
    .gte("created_at", since)
    .eq("detail->>playbook", playbookKey)
    .limit(5000);
  if (driverId) q = q.eq("detail->>driverId", driverId);
  const [{ data, error }, prepared] = await Promise.all([q, pendingPrepared(admin, orgId, playbookKey, since, driverId)]);
  if (error) fail("count acts", error);
  const acted = ((data ?? []) as Array<{ action_id: string | null }>).map((s) => s.action_id);
  const ids = [...new Set(acted.filter((id): id is string => id !== null))];
  let givenBack = new Set<string>();
  if (ids.length > 0) {
    const { data: ended, error: endedError } = await admin.from("ops_actions").select("id").eq("org_id", orgId).in("status", ["cancelled", "expired"]).in("id", ids);
    if (endedError) fail("acts given back", endedError);
    givenBack = new Set(((ended ?? []) as Array<{ id: string }>).map((a) => a.id));
  }
  const approved = prepared.filter((p) => p.approved).length;
  return { acted: acted.filter((id) => id === null || !givenBack.has(id)).length, approvedPending: approved, unapprovedPending: prepared.length - approved };
}

/** D-ORC42: runs still `running` past their lease, every org (store.ts `countExpiredLeases`). */
export async function countExpiredLeases(admin: SupabaseClient): Promise<number> {
  const { count, error } = await admin.from("ops_playbook_runs").select("id", { count: "exact", head: true }).eq("state", "running").lt("lease_expires_at", new Date().toISOString());
  if (error) fail("expired leases", error);
  return count ?? 0;
}

/**
 * Harmful sends flagged since `since` with no engine case yet (ORC-K6). The case's action key is derived from
 * the flagged action — `run:<run>:case_<kind>:<attempt>` — so "no case yet" is "no such action", read in one
 * query, and the tick asks `followups.open_case` only for what is due: idle ticks cost one read of an empty set.
 */
export async function readHarmCasesDue(admin: SupabaseClient, since: string): Promise<OpsHarmCaseDue[]> {
  const { data, error } = await admin
    .from("ops_action_events")
    .select("org_id, action_id, created_at")
    .eq("event", "harm_flagged")
    .gte("created_at", since)
    .order("created_at", { ascending: true })
    .limit(500);
  if (error) fail("harm flags", error);
  const flags = (data ?? []) as Array<{ org_id: string; action_id: string; created_at: string }>;
  if (flags.length === 0) return [];
  // Every read after the sweep is bounded by the orgs the flags name, so no row of another org is ever joined.
  const orgs = [...new Set(flags.map((f) => f.org_id))];
  const { data: acts, error: actsError } = await admin
    .from("ops_actions")
    .select("id, org_id, run_id, run_created_at, attempt")
    .in("org_id", orgs)
    .in("id", [...new Set(flags.map((f) => f.action_id))]);
  if (actsError) fail("harm flags' actions", actsError);
  const actions = new Map(((acts ?? []) as Array<{ id: string; org_id: string; run_id: string; run_created_at: string; attempt: number }>).map((a) => [a.id, a]));
  // The breaker's own record of which send lowered which playbook (0703 `ops_trip_breaker`'s evidence).
  const { data: trips, error: tripsError } = await admin.from("ops_promotions").select("evidence").in("org_id", orgs).eq("decided_as", "policy:ops-breaker").gte("created_at", since);
  if (tripsError) fail("breaker trips", tripsError);
  const tripped = new Set(((trips ?? []) as Array<{ evidence: { breaker?: { actionId?: string } } | null }>).map((t) => t.evidence?.breaker?.actionId).filter(Boolean));
  const runIds = [...new Set([...actions.values()].map((a) => a.run_id))];
  const oldest = [...actions.values()].reduce((m, a) => (a.run_created_at < m ? a.run_created_at : m), [...actions.values()][0]?.run_created_at ?? since);
  const { data: runs, error: runsError } = await admin.from("ops_playbook_runs").select("*").in("org_id", orgs).in("id", runIds).gte("created_at", oldest);
  if (runsError) fail("harm flags' runs", runsError);
  const runById = new Map(((runs ?? []) as OpsRunRow[]).map((r) => [r.id, r]));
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
  const { data: opened, error: openedError } = await admin.from("ops_actions").select("org_id, idempotency_key").in("org_id", orgs).in("idempotency_key", [...seen]);
  if (openedError) fail("engine cases opened", openedError);
  const done = new Set(((opened ?? []) as Array<{ org_id: string; idempotency_key: string }>).map((o) => `${o.org_id}|${o.idempotency_key}`));
  return due.filter((d) => !done.has(`${d.run.org_id}|run:${d.run.id}:case_${d.kind}:${d.attempt}`));
}
