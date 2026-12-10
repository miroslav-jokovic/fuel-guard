// What the engine tells the rest of the API about its runs (OPERATIONS-ORCHESTRATOR-PLAN ORC-K4a): the
// Follow-ups desk's colour (D-ORC9, asked for in orchestrator-log/2026-12-02-ORC-C2b-case-api.md), a run's
// history for the desk (ORC-C3), the owner's escalation minutes (D-ORC22, Q-ORC8), and the latest run per
// subject for a module that shows why its own record is stuck (D-RW66, Open work orders).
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
  fetchAllPaged,
  timelineDetail,
  timelineWorker,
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
  /** The run's truck (`ops_playbook_runs.vehicle_id`): who owns its case asks it (D-ORC117, idling's own dispatcher). */
  vehicleId: string | null;
}

interface RunRow {
  id: string;
  created_at: string;
  playbook_key: string;
  state: OpsRunState;
  outcome: OpsRunOutcome | null;
  reason: string | null;
  updated_at: string;
  vehicle_id?: string | null;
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
    .select("id, created_at, playbook_key, state, outcome, reason, updated_at, vehicle_id")
    .eq("org_id", orgId)
    .in("id", ids);
  if (error) fail("runs for cases", error);
  const runs = (data ?? []) as RunRow[];
  if (runs.length === 0) return [];

  // Only `wait` steps: a few per run (one per acted cycle, at most `maxAttempts`), never the minute-by-minute
  // re-check verifies. Bounded below by the oldest run's month. Paged all the same (audit 2026-12-03, defect 4):
  // 200 runs × a playbook's `maxAttempts` passes PostgREST's 1,000-row answer from six attempts up, and a wait cut
  // off there would colour a case from an older recheck without a word.
  const oldest = runs.reduce((m, r) => (r.created_at < m ? r.created_at : m), runs[0]!.created_at);
  type Wait = { run_id: string; detail: { dueAt?: unknown } | null; created_at: string };
  const waits = await fetchAllPaged<Wait>((from, to) =>
    admin
      .from("ops_playbook_steps")
      .select("run_id, detail, created_at")
      .eq("org_id", orgId)
      .eq("kind", "wait")
      .in("run_id", runs.map((r) => r.id))
      .gte("run_created_at", oldest)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to),
  ).catch((e: Error) => fail("runs' recheck waits", e));
  const latestWait = new Map<string, { dueAt: string; at: string }>();
  for (const w of waits) {
    const dueAt = typeof w.detail?.dueAt === "string" ? w.detail.dueAt : null;
    if (!dueAt) continue;
    const seen = latestWait.get(w.run_id);
    if (!seen || w.created_at > seen.at) latestWait.set(w.run_id, { dueAt, at: w.created_at });
  }

  return runs.map((r) => [r.id, caseRun(r, latestWait.get(r.id)?.dueAt ?? null)]);
}

function caseRun(r: RunRow, recheckDueAt: string | null): OpsCaseRun {
  const base = { state: r.state, outcome: r.outcome, recheckDueAt, playbookKey: r.playbook_key, reason: r.reason, vehicleId: r.vehicle_id ?? null };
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
    worker: timelineWorker(s.kind, s.detail),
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

/** The newest run on one subject, as a module's own page shows it (D-RW66). */
export interface OpsLatestRun {
  runId: string;
  state: OpsRunState;
  /** Why it ended `held`, `failed` or `cancelled`; null while open or once resolved. */
  reason: string | null;
  updatedAt: string;
}

/**
 * The newest run of one playbook on each subject (D-RW66, MAIN ruling 2026-12-10 BLACK Q5): Open work orders shows
 * an approved order that is not in FleetPal under "Stuck", with the run's reason in words and a link to its
 * timeline (`readRunTimeline`). A subject with no run is absent. Read through `ops_playbook_runs_subject_idx`
 * (org, playbook, subject kind, subject id, 0691); every run of those subjects is paged, newest first, and the first
 * per subject kept. A worker starts at most `maxRunsPerSource` runs per subject, so the rows stay few.
 */
export async function readLatestRunsBySubject(
  admin: SupabaseClient,
  orgId: string,
  playbookKey: string,
  subjectKind: string,
  subjectIds: readonly string[],
): Promise<Map<string, OpsLatestRun>> {
  const out = new Map<string, OpsLatestRun>();
  type Row = { id: string; subject_id: string; created_at: string; state: OpsRunState; reason: string | null; updated_at: string };
  for (const ids of chunks([...new Set(subjectIds)], IDS_PER_READ)) {
    const rows = await fetchAllPaged<Row>((from, to) =>
      admin
        .from("ops_playbook_runs")
        .select("id, subject_id, created_at, state, reason, updated_at")
        .eq("org_id", orgId)
        .eq("playbook_key", playbookKey)
        .eq("subject_kind", subjectKind)
        .in("subject_id", ids)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
    ).catch((e: Error) => fail("latest runs by subject", e));
    for (const r of [...rows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))) {
      if (out.has(r.subject_id)) continue;
      out.set(r.subject_id, { runId: r.id, state: r.state, reason: r.state === "resolved" ? null : r.reason, updatedAt: new Date(Date.parse(r.updated_at)).toISOString() });
    }
  }
  return out;
}
