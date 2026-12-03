// The review ledger's reads and its two writes (OPERATIONS-ORCHESTRATOR-PLAN D-ORC31, ORC-K5). A verdict goes
// through 0703 `ops_record_review`, which also records a harmful verdict and trips the breaker in the same
// transaction (D-ORC33); the day's draw goes through 0707 `ops_record_review_sample`, because since 0707 only a
// decision the seeded sample drew can be graded or counted (engine audit 2026-12-03, defect 2).
//
// ORG-SCOPED: every read names its org — proven by reviewRoutes.test.ts "every read of the sample names its org"
// (`expectOrgScoped`).
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OpsReviewCandidate, OpsReviewVerdict, OpsStepOutcome } from "@silvicom/shared";
import { refuseOrFail } from "./settingsStore.js";

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`ops reviews: ${what} failed: ${error?.message ?? "no data"}`);
};

/** One request reads at most this many steps per kind of candidate; past it the sample says `truncated`. */
const PAGE = 1000;
const MAX_PAGES = 10;

interface StepRow {
  run_id: string;
  run_created_at: string;
  step_key: string;
  attempt: number;
  playbook_version: number;
}

/**
 * Every decision of one org × playbook in one carrier day that a reviewer may be shown (D-ORC31): the act steps,
 * the verify steps that held AND stored their facts (a hold nobody can re-read cannot be reviewed), and which
 * act steps' sends the machine flagged (their `harm_<step>` step held `harmful_send`). Disputes are always
 * false: no reply label exists yet (plan §4b G5, D-ORC19 is for the first playbook that classifies replies).
 */
export async function readReviewCandidates(
  admin: SupabaseClient,
  orgId: string,
  playbookKey: string,
  window: { start: string; endExclusive: string },
): Promise<{ candidates: OpsReviewCandidate[]; truncated: boolean }> {
  const read = async (what: string, narrow: (q: ReturnType<typeof base>) => ReturnType<typeof base>) => {
    const rows: StepRow[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const { data, error } = await narrow(base())
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(page * PAGE, page * PAGE + PAGE - 1);
      if (error) fail(`read ${what}`, error);
      const got = (data ?? []) as StepRow[];
      rows.push(...got);
      if (got.length < PAGE) return { rows, truncated: false };
    }
    return { rows, truncated: true };
  };
  // Steps are partitioned by their RUN's creation month (0691); no step of this day belongs to a run created
  // after the day ended, so that bound prunes every later month. A run may be older than the day, so there is
  // no lower bound on it.
  const base = () =>
    admin
      .from("ops_playbook_steps")
      .select("run_id, run_created_at, step_key, attempt, playbook_version")
      .eq("org_id", orgId)
      .eq("detail->>playbook", playbookKey)
      .gte("created_at", window.start)
      .lt("created_at", window.endExclusive)
      .lt("run_created_at", window.endExclusive);
  const [acts, holds, harms] = await Promise.all([
    // A confirmed action's own `acted` step (D-ORC39, ORC-K6) carries `approvedBy`: it records the run acting on a
    // person's approval of a decision that is already a candidate (its `awaiting_confirm` step, which its harm
    // check names), so sampling it too would count one decision twice and let its approver review it.
    read("act steps", (q) => q.eq("kind", "act").in("outcome", ["would_act", "acted", "awaiting_confirm"]).is("detail->>approvedBy", null)),
    read("held verify steps", (q) => q.eq("kind", "verify").eq("step_key", "verify").eq("outcome", "held").not("detail->facts", "is", null)),
    read("harm checks", (q) => q.eq("kind", "verify").eq("outcome", "held").eq("hold_reason", "harmful_send")),
  ]);
  const flagged = new Set(harms.rows.map((h) => `${h.run_id}:${h.step_key.replace(/^harm_/, "")}:${h.attempt}`));
  const candidate = (r: StepRow, decision: "act" | "hold"): OpsReviewCandidate => ({
    runId: r.run_id,
    runCreatedAt: r.run_created_at,
    stepKey: r.step_key,
    attempt: r.attempt,
    version: r.playbook_version,
    decision,
    disputed: false,
    harmFlagged: decision === "act" && flagged.has(`${r.run_id}:${r.step_key}:${r.attempt}`),
  });
  return {
    candidates: [...acts.rows.map((r) => candidate(r, "act")), ...holds.rows.map((r) => candidate(r, "hold"))],
    truncated: acts.truncated || holds.truncated || harms.truncated,
  };
}

export interface ReviewStepDetail {
  outcome: OpsStepOutcome;
  holdReason: string | null;
  at: string;
  detail: Record<string, unknown> | null;
  actionId: string | null;
}

const stepKeyOf = (runId: string, stepKey: string, attempt: number) => `${runId}:${stepKey}:${attempt}`;

/**
 * What a reviewer is shown for the chosen decisions: each step's outcome, facts and action; who has reviewed
 * it and the caller's own newest verdict; and which actions the caller approved (they may not grade those).
 */
export async function readReviewDetails(
  admin: SupabaseClient,
  orgId: string,
  chosen: readonly { runId: string; runCreatedAt: string; stepKey: string; attempt: number }[],
  userId: string,
): Promise<{ steps: Map<string, ReviewStepDetail>; reviews: Map<string, { reviewers: number; mine: OpsReviewVerdict | null }>; ownApprovals: Set<string> }> {
  const steps = new Map<string, ReviewStepDetail>();
  const reviews = new Map<string, { reviewers: number; mine: OpsReviewVerdict | null }>();
  const ownApprovals = new Set<string>();
  if (chosen.length === 0) return { steps, reviews, ownApprovals };
  const runIds = [...new Set(chosen.map((c) => c.runId))];
  const oldest = chosen.reduce((m, c) => (c.runCreatedAt < m ? c.runCreatedAt : m), chosen[0]!.runCreatedAt);
  const wanted = new Set(chosen.map((c) => stepKeyOf(c.runId, c.stepKey, c.attempt)));

  const [stepRes, reviewRes] = await Promise.all([
    admin
      .from("ops_playbook_steps")
      .select("run_id, step_key, attempt, outcome, hold_reason, created_at, detail, action_id")
      .eq("org_id", orgId)
      .in("run_id", runIds)
      .gte("run_created_at", oldest)
      .in("step_key", [...new Set(chosen.map((c) => c.stepKey))]),
    admin.from("ops_reviews").select("run_id, step_key, attempt, reviewer, verdict, created_at").eq("org_id", orgId).in("run_id", runIds).order("created_at", { ascending: true }),
  ]);
  if (stepRes.error) fail("read chosen steps", stepRes.error);
  if (reviewRes.error) fail("read reviews", reviewRes.error);
  type S = { run_id: string; step_key: string; attempt: number; outcome: OpsStepOutcome; hold_reason: string | null; created_at: string; detail: Record<string, unknown> | null; action_id: string | null };
  for (const s of (stepRes.data ?? []) as S[]) {
    const k = stepKeyOf(s.run_id, s.step_key, s.attempt);
    if (wanted.has(k)) steps.set(k, { outcome: s.outcome, holdReason: s.hold_reason, at: s.created_at, detail: s.detail, actionId: s.action_id });
  }
  type R = { run_id: string; step_key: string; attempt: number; reviewer: string; verdict: OpsReviewVerdict };
  const byStep = new Map<string, Map<string, OpsReviewVerdict>>();
  for (const r of (reviewRes.data ?? []) as R[]) {
    const k = stepKeyOf(r.run_id, r.step_key, r.attempt);
    const m = byStep.get(k) ?? new Map<string, OpsReviewVerdict>();
    m.set(r.reviewer, r.verdict); // oldest first, so the last write is each reviewer's newest verdict
    byStep.set(k, m);
  }
  for (const [k, m] of byStep) reviews.set(k, { reviewers: m.size, mine: m.get(userId) ?? null });

  const actionIds = [...steps.values()].flatMap((s) => (s.actionId ? [s.actionId] : []));
  if (actionIds.length > 0) {
    const { data, error } = await admin.from("ops_action_events").select("action_id").eq("org_id", orgId).in("action_id", actionIds).eq("event", "approved").eq("detail->>by", userId);
    if (error) fail("read own approvals", error);
    for (const e of (data ?? []) as Array<{ action_id: string }>) ownApprovals.add(e.action_id);
  }
  return { steps, reviews, ownApprovals };
}

/** One verdict through 0703 `ops_record_review`; its refusals become `OpsWriteRefused` (settingsStore.ts). */
export async function recordReview(
  admin: SupabaseClient,
  r: { orgId: string; userId: string; playbookKey: string; runId: string; runCreatedAt: string; stepKey: string; attempt: number; verdict: OpsReviewVerdict; harmKind: string | null; note: string | null },
): Promise<{ reviewId: string; demoted: boolean }> {
  const { data, error } = await admin.rpc("ops_record_review", {
    p_org: r.orgId,
    p_user: r.userId,
    p_playbook: r.playbookKey,
    p_run: r.runId,
    p_run_created_at: r.runCreatedAt,
    p_step_key: r.stepKey,
    p_attempt: r.attempt,
    p_verdict: r.verdict,
    p_harm_kind: r.harmKind,
    p_note: r.note,
  });
  if (error) refuseOrFail("ops_record_review", error);
  const row = (Array.isArray(data) ? data[0] : data) as { review_id: string; demoted: boolean } | null;
  if (!row) return fail("ops_record_review", null);
  return { reviewId: row.review_id, demoted: row.demoted };
}

/**
 * Records which decisions one closed carrier day's sample drew (0707 `ops_record_review_sample`). The draw is
 * `opsReviewSample`'s — the ONE sampler, in shared — and the database keeps it rather than recomputing it, so a
 * verdict and the promotion evidence can be held to it without a second copy of the rule in SQL. Idempotent: the
 * sampler is pure over a day that is over, so a second read records nothing new.
 */
export async function recordReviewSample(
  admin: SupabaseClient,
  s: { orgId: string; playbookKey: string; day: string; seed: string; chosen: readonly { runId: string; runCreatedAt: string; stepKey: string; attempt: number; version: number; why: string }[] },
): Promise<void> {
  if (s.chosen.length === 0) return;
  const { error } = await admin.rpc("ops_record_review_sample", {
    p_org: s.orgId,
    p_playbook: s.playbookKey,
    p_day: s.day,
    p_seed: s.seed,
    p_items: s.chosen.map((c) => ({ runId: c.runId, runCreatedAt: c.runCreatedAt, stepKey: c.stepKey, attempt: c.attempt, version: c.version, why: c.why })),
  });
  if (error) fail("ops_record_review_sample", error);
}
