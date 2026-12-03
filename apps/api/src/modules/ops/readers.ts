// What the engine tells the rest of the API about its runs (OPERATIONS-ORCHESTRATOR-PLAN ORC-K4a): the
// Follow-ups desk's colour (D-ORC9, asked for in orchestrator-log/2026-12-02-ORC-C2b-case-api.md), a run's
// history for the desk (ORC-C3), and the owner's escalation minutes (D-ORC22, Q-ORC8).
//
// Only `modules/ops` names an `ops_*` table (D-ORC3, D-ARC3), so the desk asks through these functions and
// never reads `ops_playbook_runs` itself.
//
// ORG-SCOPED: every read names its org (the API reads with the service role, which bypasses RLS) — proven by
// readers.test.ts "every read names its org" (`expectOrgScoped`).
//
// PARTITIONS: runs are partitioned by `created_at` and steps by `run_created_at`, by month (0691, Q-ORC1). A
// case carries only its `run_id` (0695 has no run_created_at: the partition key is the engine's business),
// so a run is found by `ops_playbook_runs_id_idx` — one index probe per monthly partition — and every step
// read after it names the run's own `run_created_at`, which prunes the steps to the run's month.
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  OPS_TIMELINE_MAX_STEPS,
  timelineDetail,
  type CaseColourRun,
  type OpsMode,
  type OpsRunOutcome,
  type OpsRunState,
  type OpsRunTimeline,
  type OpsStepKind,
  type OpsStepOutcome,
} from "@silvicom/shared";

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`ops readers: ${what} failed: ${error?.message ?? "no data"}`);
};

/** Run ids per `in (…)` filter: 200 uuids keep a PostgREST URL well under any proxy's line limit. */
const IDS_PER_READ = 200;

const chunks = <T>(xs: readonly T[], n: number): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * What the desk's colour needs from a run (`CaseColourRun`, D-ORC9), plus the two facts the escalation step
 * (ORC-C3) needs to tell an ended run apart: which playbook, and why it ended. `caseColour` ignores both.
 */
export interface OpsCaseRun extends CaseColourRun {
  playbookKey: string;
  /** Why it ended `held`, `failed` or `cancelled` (`attempts_exhausted`, `stale_fact: position`, …); else null. */
  reason: string | null;
}

interface RunRow {
  id: string;
  created_at: string;
  playbook_key: string;
  state: OpsRunState;
  outcome: OpsRunOutcome | null;
  reason: string | null;
  updated_at: string;
}

/**
 * The run behind each case, by run id, for the case's colour (D-ORC9). A run id this org does not own is
 * simply absent from the map, so a case pointing at it is coloured from the case alone.
 *
 * `recheckDueAt` is the due time of the run's latest `wait` step: the recheck the runner schedules after the
 * playbook ACTED (runner.ts). A re-check HOLD ("not yet", ORC-K3b) writes no wait step and is not a recheck
 * here: a truck still counting toward its first text is waiting, not unresolved.
 *
 * `stillPresent` is what that recheck saw:
 * - `false` once the run resolved (the problem was gone, or was never one);
 * - `true` when the runner has claimed the run since the recheck was due and the run is still open
 *   (`waiting` or `awaiting_confirm`). Every claim writes `updated_at` (0691 `ops_claim_runs`), a run is
 *   only claimed once its `due_at` — the wait's due time — has passed, and a claim that found the problem
 *   gone would have resolved the run. Nothing else writes an open run after its wait;
 * - `null` otherwise: no recheck yet, mid-recheck (`running`), or the run ended some other way.
 */
export async function readRunsForCases(admin: SupabaseClient, orgId: string, runIds: readonly string[]): Promise<Map<string, OpsCaseRun>> {
  const out = new Map<string, OpsCaseRun>();
  for (const ids of chunks([...new Set(runIds)], IDS_PER_READ)) {
    for (const [id, run] of await readCaseRunChunk(admin, orgId, ids)) out.set(id, run);
  }
  return out;
}

async function readCaseRunChunk(admin: SupabaseClient, orgId: string, ids: string[]): Promise<Array<[string, OpsCaseRun]>> {
  const { data, error } = await admin
    .from("ops_playbook_runs")
    .select("id, created_at, playbook_key, state, outcome, reason, updated_at")
    .eq("org_id", orgId)
    .in("id", ids);
  if (error) fail("runs for cases", error);
  const runs = (data ?? []) as RunRow[];
  if (runs.length === 0) return [];

  // Only `wait` steps: a few per run (one per acted cycle, at most `maxAttempts`), never the minute-by-minute
  // re-check verifies. Bounded below by the oldest run's month.
  const oldest = runs.reduce((m, r) => (r.created_at < m ? r.created_at : m), runs[0]!.created_at);
  const { data: waits, error: waitsError } = await admin
    .from("ops_playbook_steps")
    .select("run_id, detail, created_at")
    .eq("org_id", orgId)
    .eq("kind", "wait")
    .in("run_id", runs.map((r) => r.id))
    .gte("run_created_at", oldest);
  if (waitsError) fail("runs' recheck waits", waitsError);
  const latestWait = new Map<string, { dueAt: string; at: string }>();
  for (const w of (waits ?? []) as Array<{ run_id: string; detail: { dueAt?: unknown } | null; created_at: string }>) {
    const dueAt = typeof w.detail?.dueAt === "string" ? w.detail.dueAt : null;
    if (!dueAt) continue;
    const seen = latestWait.get(w.run_id);
    if (!seen || w.created_at > seen.at) latestWait.set(w.run_id, { dueAt, at: w.created_at });
  }

  return runs.map((r) => [r.id, caseRun(r, latestWait.get(r.id)?.dueAt ?? null)]);
}

function caseRun(r: RunRow, recheckDueAt: string | null): OpsCaseRun {
  const base = { state: r.state, outcome: r.outcome, recheckDueAt, playbookKey: r.playbook_key, reason: r.reason };
  if (r.state === "resolved") return { ...base, stillPresent: false };
  const lookedSince = recheckDueAt !== null && Date.parse(r.updated_at) >= Date.parse(recheckDueAt);
  return { ...base, stillPresent: lookedSince && (r.state === "waiting" || r.state === "awaiting_confirm") ? true : null };
}

interface StepRow {
  id: string;
  kind: OpsStepKind;
  outcome: OpsStepOutcome;
  hold_reason: string | null;
  step_key: string;
  attempt: number;
  mode: OpsMode | null;
  principal: string | null;
  action_id: string | null;
  detail: Record<string, unknown> | null;
  created_at: string;
}

/**
 * One run's history for the desk (ORC-C3), oldest step first, or null when this org has no such run. Steps
 * are append-only (0691), so this is the record as it happened. `detail` is cut to the keys a screen may show
 * (`OPS_TIMELINE_DETAIL_KEYS`); `facts_hash` and `ai` are not read.
 */
export async function readRunTimeline(admin: SupabaseClient, orgId: string, runId: string): Promise<OpsRunTimeline | null> {
  const { data: runData, error: runError } = await admin
    .from("ops_playbook_runs")
    .select("id, created_at, playbook_key, playbook_version, state, outcome, reason, due_at, ended_at")
    .eq("org_id", orgId)
    .eq("id", runId)
    .maybeSingle();
  if (runError) fail("run", runError);
  const run = runData as { id: string; created_at: string; playbook_key: string; playbook_version: number; state: OpsRunState; outcome: OpsRunOutcome | null; reason: string | null; due_at: string; ended_at: string | null } | null;
  if (!run) return null;

  // Newest first with a cap, then reversed: a long re-check (one verify a minute) keeps its latest steps.
  const { data, error } = await admin
    .from("ops_playbook_steps")
    .select("id, kind, outcome, hold_reason, step_key, attempt, mode, principal, action_id, detail, created_at")
    .eq("org_id", orgId)
    .eq("run_id", run.id)
    .eq("run_created_at", run.created_at)
    .order("created_at", { ascending: false })
    .limit(OPS_TIMELINE_MAX_STEPS + 1);
  if (error) fail("run steps", error);
  const rows = (data ?? []) as StepRow[];
  const truncated = rows.length > OPS_TIMELINE_MAX_STEPS;
  const steps = rows.slice(0, OPS_TIMELINE_MAX_STEPS).reverse().map((s) => ({
    id: s.id,
    kind: s.kind,
    outcome: s.outcome,
    holdReason: s.hold_reason,
    stepKey: s.step_key,
    attempt: s.attempt,
    mode: s.mode,
    principal: s.principal,
    actionId: s.action_id,
    createdAt: s.created_at,
    detail: timelineDetail(s.detail),
  }));
  return {
    run: {
      id: run.id,
      playbookKey: run.playbook_key,
      playbookVersion: run.playbook_version,
      state: run.state,
      outcome: run.outcome,
      reason: run.reason,
      dueAt: run.due_at,
      createdAt: run.created_at,
      endedAt: run.ended_at,
    },
    steps,
    truncated,
  };
}

/**
 * The owner's minutes per escalation rung for this playbook (`ops_playbook_settings.escalation_minutes`,
 * Q-ORC8), or null when the playbook's declared ladder applies — no settings row, or a row with no minutes.
 * Lay it over the declaration with `effectiveEscalation` (packages/shared/src/ops/escalation.ts): the rungs
 * and their roles are the playbook's, only the minutes are the owner's (D-ORC22).
 */
export async function readPlaybookEscalation(admin: SupabaseClient, orgId: string, playbookKey: string): Promise<number[] | null> {
  const { data, error } = await admin
    .from("ops_playbook_settings")
    .select("escalation_minutes")
    .eq("org_id", orgId)
    .eq("playbook_key", playbookKey)
    .maybeSingle();
  if (error) fail("escalation minutes", error);
  return (data as { escalation_minutes: number[] | null } | null)?.escalation_minutes ?? null;
}

/**
 * Has this playbook ever been at `confirm` or above for the org (ORC-P2b, D-ORC45, Q-ORC18)? Read from the
 * append-only `ops_promotions` record (0691), which every mode change writes in the same transaction as the
 * change itself (0701, 0703): a playbook row whose `to_mode` was `confirm` or `act`. The idling playbook's
 * episode tier asks it to keep idle texts frozen for good once the owner handed idling over, whatever the mode
 * is now — a demotion, the breaker's (`policy:ops-breaker`, also a row here) or the org's cap never hands sending
 * back. It reads the PLAYBOOK's own rows, the owner's decision; the org cap's rows are `'*'`'s and do not count.
 */
export async function playbookEverPastWatch(admin: SupabaseClient, orgId: string, playbookKey: string): Promise<boolean> {
  const { data, error } = await admin
    .from("ops_promotions")
    .select("id")
    .eq("org_id", orgId)
    .eq("playbook_key", playbookKey)
    .in("to_mode", ["confirm", "act"] satisfies OpsMode[])
    .limit(1);
  if (error) fail("promotions", error);
  return (data ?? []).length > 0;
}
