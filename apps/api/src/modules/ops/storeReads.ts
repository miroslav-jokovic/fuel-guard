// The two reads detectors and spacing gates use (OPERATIONS-ORCHESTRATOR-PLAN ORC-K3b), beside store.ts so
// `supabaseOpsStore` stays inside its function and file budgets. Same rules as store.ts: only this module names an
// `ops_*` table, and every read names its org (`expectOrgScoped`):
// proven by store.test.ts "every table read names its org; the global switch is the one table with none (0700)".
//
// Both read EVERY row, page by page (audit 2026-12-03, defect 4). They used to stop at `.limit(5000)` and say
// nothing: a detector past the cap would not see a signal's earlier run and start a second one, and a spacing gate
// would not see its own earlier text and send another — a silent truncation that ends as a duplicate message. And
// PostgREST answers at most 1,000 rows a request whatever the limit says, so the cap was never even 5,000.
// `fetchAllPaged` pages until a short page, in a stable order (created_at, id) so no row is skipped or read twice
// across pages; `fetchAllPagedIn` also cuts the id lists, whose URL is the other ceiling (packages/shared paging.ts).
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPaged, fetchAllPagedIn, type OpsRunState, type OpsStepOutcome } from "@silvicom/shared";
import type { OpsActRecord, OpsSourceRun } from "./store.js";
import { approvedPendingActs } from "./storeRails.js";

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`ops store: ${what} failed: ${error?.message ?? "no data"}`);
};

export async function readRunsForSources(admin: SupabaseClient, orgId: string, playbookKey: string, sourceKind: string, sourceIds: readonly string[], since: string): Promise<OpsSourceRun[]> {
  if (sourceIds.length === 0) return [];
  type Row = { id: string; source_id: string; state: OpsRunState; reason: string | null; created_at: string };
  // `created_at >= since` keeps the read inside the months the signals can have runs in (partition pruning).
  const rows = await fetchAllPagedIn<Row>(sourceIds, (ids) => (from, to) =>
    admin
      .from("ops_playbook_runs")
      .select("id, source_id, state, reason, created_at")
      .eq("org_id", orgId)
      .eq("playbook_key", playbookKey)
      .eq("source_kind", sourceKind)
      .in("source_id", [...ids])
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  ).catch((e: Error) => fail("runs for sources", e));
  const shadowOnly = await readShadowOnlyRuns(admin, orgId, rows.filter((r) => r.state === "held" && r.reason === ATTEMPTS_EXHAUSTED).map((r) => r.id), since);
  return rows.map((r) => ({
    sourceId: r.source_id,
    state: r.state,
    reason: r.reason,
    createdAt: new Date(Date.parse(r.created_at)).toISOString(),
    shadowExhausted: shadowOnly.has(r.id),
  }));
}

const ATTEMPTS_EXHAUSTED = "attempts_exhausted";

/**
 * D-RW62 (REPAIR-WORKER-PLAN §4e, MAIN audit ruling 2026-12-09): of the runs that used up their attempts, the ones
 * that only ever recorded `would_act` — Shadow's "I would have" — and never acted or asked a person
 * (`acted`, `awaiting_confirm`). Read only for those runs, so a detector tick costs one more query only when a
 * source has such a run at all. `run_created_at >= since` prunes the steps' partitions as the runs read does.
 */
async function readShadowOnlyRuns(admin: SupabaseClient, orgId: string, runIds: readonly string[], since: string): Promise<Set<string>> {
  if (runIds.length === 0) return new Set();
  type Step = { id: string; run_id: string; outcome: OpsStepOutcome };
  const steps = await fetchAllPagedIn<Step>(runIds, (ids) => (from, to) =>
    admin
      .from("ops_playbook_steps")
      .select("id, run_id, outcome")
      .eq("org_id", orgId)
      .eq("kind", "act")
      .in("run_id", [...ids])
      .in("outcome", ["would_act", "acted", "awaiting_confirm"])
      .gte("run_created_at", since)
      .order("id", { ascending: true })
      .range(from, to),
  ).catch((e: Error) => fail("shadow-only runs", e));
  const would = new Set(steps.filter((x) => x.outcome === "would_act").map((x) => x.run_id));
  for (const x of steps) if (x.outcome !== "would_act") would.delete(x.run_id);
  return would;
}

type StepRow = { run_id: string; run_created_at: string; step_key: string; detail: { driverId?: string | null; decisionStepKey?: string } | null; created_at: string };

export async function readRecentActs(admin: SupabaseClient, orgId: string, playbookKey: string, outcomes: readonly OpsStepOutcome[], since: string): Promise<OpsActRecord[]> {
  const recorded = await fetchAllPaged<StepRow>((from, to) =>
    admin
      .from("ops_playbook_steps")
      .select("run_id, run_created_at, step_key, detail, created_at")
      .eq("org_id", orgId)
      .eq("kind", "act")
      .in("outcome", outcomes as string[])
      .gte("created_at", since)
      .eq("detail->>playbook", playbookKey)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  ).catch((e: Error) => fail("recent acts", e));
  // D-ORC39: a confirmed action still waiting to run is an act already, under its decision's key.
  const steps = [...recorded, ...(outcomes.includes("acted") ? ((await approvedPendingActs(admin, orgId, playbookKey, since)) as StepRow[]) : [])];
  if (steps.length === 0) return [];
  const runIds = [...new Set(steps.map((x) => x.run_id))];
  const oldest = steps.reduce((m, x) => (x.run_created_at < m ? x.run_created_at : m), steps[0]!.run_created_at);
  const runs = await fetchAllPagedIn<{ id: string; source_id: string | null }>(runIds, (ids) => (from, to) =>
    admin
      .from("ops_playbook_runs")
      .select("id, source_id")
      .eq("org_id", orgId)
      .in("id", [...ids])
      .gte("created_at", oldest)
      .order("id", { ascending: true })
      .range(from, to),
  ).catch((e: Error) => fail("recent acts' runs", e));
  const source = new Map(runs.map((r) => [r.id, r.source_id]));
  return steps.map((x) => ({ runId: x.run_id, sourceId: source.get(x.run_id) ?? null, stepKey: x.detail?.decisionStepKey ?? x.step_key, driverId: x.detail?.driverId ?? null, at: x.created_at }));
}

/**
 * D-ORC67: what the org's model turns cost since `since` (micro-dollars) — the daily AI budget, derived from the
 * `turn` steps' own `ai.costMicroUsd`, no ledger. Paged like every read here: a budget summed over a silently
 * capped page would let a busy day spend past its ceiling.
 */
export async function readTurnCostSince(admin: SupabaseClient, orgId: string, since: string): Promise<number> {
  const rows = await fetchAllPaged<{ ai: { costMicroUsd?: number } | null }>((from, to) =>
    admin
      .from("ops_playbook_steps")
      .select("ai")
      .eq("org_id", orgId)
      .eq("kind", "turn")
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  ).catch((e: Error) => fail("turn cost", e));
  return rows.reduce((n, r) => n + (Number(r.ai?.costMicroUsd) || 0), 0);
}

/** One completed action of a run: its step and what the capability answered (`ops_actions.result`). */
export interface RunSucceededAction {
  stepKey: string;
  result: Record<string, unknown> | null;
}

/**
 * The COMPLETED (`succeeded`) actions of one run through one capability, with their results — a playbook's own record
 * of what it did (REPAIR-WORKER-PLAN RW-B4). The `repair_bills` runtime settles its bills ledger from this, never
 * from the case's table: another bill on the same truck attaches to that case and re-stamps its run. The result
 * carries the case the hand-off went to (`followups.open_case` answers `{ caseId }`), which the ledger records
 * (0770, lane B audit B#3). A Shadow run records `would_act` and opens no action, so it finds nothing here, and
 * settles nothing. One row per step: a step completes once (its idempotency key), the newest wins if ever two.
 */
export async function readRunSucceededActions(admin: SupabaseClient, orgId: string, runId: string, capability: string): Promise<RunSucceededAction[]> {
  const { data, error } = await admin
    .from("ops_actions")
    .select("step_key, result, settled_at")
    .eq("org_id", orgId)
    .eq("run_id", runId)
    .eq("capability_key", capability)
    .eq("status", "succeeded")
    .order("settled_at", { ascending: false })
    .limit(100);
  if (error) fail("run succeeded actions", error);
  const byStep = new Map<string, RunSucceededAction>();
  for (const r of (data ?? []) as { step_key: string; result: Record<string, unknown> | null }[]) {
    if (!byStep.has(r.step_key)) byStep.set(r.step_key, { stepKey: r.step_key, result: r.result ?? null });
  }
  return [...byStep.values()];
}
