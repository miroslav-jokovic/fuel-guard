// D-ORC58's one measure of whether a worker works, read from the engine's own records (OPERATIONS-ORCHESTRATOR-PLAN
// v2 ORC-R5; asked for by lane R and added to lane K's module, as `overviewReads.ts` was for ORC-R2, because only this
// module names an `ops_*` table). Per playbook, over [from, to): the six figures the plan names, and nothing derived
// from anything but `ops_playbook_runs` and `ops_playbook_steps` — "figures equal the step records" is the step's proof.
//
// ── WHAT EACH FIGURE COUNTS ────────────────────────────────────────────────────────────────────────────────────────
//  · closedAlone   — runs that ENDED in the window `resolved` / `fixed` with no person anywhere on them: no `escalate`
//                    step and no act that waited on a person (`awaiting_confirm`), whenever those were written. A run
//                    a person was asked about is not "closed by the system alone", even if it later resolved.
//  · closedLegit   — runs that ended in the window `resolved` / `not_a_problem` ("no action needed"), on the same
//                    no-person condition: a person deciding it was legit is a person's close.
//  · escalated     — runs with an `escalate` step written in the window (the runner's attempts-exhausted hold and the
//                    worker's own `escalate`, runTurn.ts), each run once however many it wrote.
//  · reopened      — of the runs counted in closedAlone + closedLegit, those whose subject (same playbook, same
//                    subject) started a new run within 24 h of the close. A close late in the window can still be
//                    reopened after the read: the daily email reads at 07:00, so its last day is "so far".
//  · fallbackTurns — `fallback` steps written in the window: turns the code rule decided (D-ORC54), the model never
//                    asked (no key, budget) included.
//  · aiCostMicroUsd — the `turn` steps' `ai.costMicroUsd` written in the window, as the daily budget sums them
//                    (`readTurnCostSince`), per playbook here.
//
// Every read names its org (`expectOrgScoped`) and is paged to the end (storeReads.ts's audit: PostgREST answers at
// most 1,000 rows, so a `.limit()` would cut a busy week short and say nothing). The steps are matched to their runs
// by `detail->>playbook`, which every step carries (runner.ts and runTurn.ts both write it), so no run-id list is
// ever put in a URL. A failed read throws: a figure that reads as zero would say "nothing happened" (D-ORC25).
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPaged, orgPlaybookMode, type OpsMode } from "@silvicom/shared";
import { readOrgModes } from "./settingsStore.js";

export interface OpsWorkerWeek {
  /** The org's effective mode now (its own under the org cap), so a Shadow week reads as one. */
  mode: OpsMode;
  closedAlone: number;
  closedLegit: number;
  escalated: number;
  reopened: number;
  fallbackTurns: number;
  aiCostMicroUsd: number;
}

/** A close followed by a new run on the same subject within this long is a reopen (D-ORC58). */
export const OPS_REOPEN_WINDOW_MS = 24 * 60 * 60_000;

const fail = (what: string, e: Error): never => {
  throw new Error(`ops week: ${what} failed: ${e.message}`);
};

type EndedRun = { id: string; created_at: string; subject_kind: string; subject_id: string; outcome: "fixed" | "not_a_problem"; ended_at: string };
type StartedRun = { id: string; subject_kind: string; subject_id: string; created_at: string };
type PersonStep = { run_id: string; kind: string; created_at: string };

async function readOne(admin: SupabaseClient, orgId: string, key: string, from: string, to: string): Promise<Omit<OpsWorkerWeek, "mode">> {
  const reopenUntil = new Date(Date.parse(to) + OPS_REOPEN_WINDOW_MS).toISOString();

  const ended = await fetchAllPaged<EndedRun>((a, b) =>
    admin
      .from("ops_playbook_runs")
      .select("id, created_at, subject_kind, subject_id, outcome, ended_at")
      .eq("org_id", orgId)
      .eq("playbook_key", key)
      .eq("state", "resolved")
      .gte("ended_at", from)
      .lt("ended_at", to)
      .lt("created_at", to) // a run ends after it starts: keeps the read inside the months it can be in
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(a, b),
  ).catch((e: Error) => fail("runs closed", e));

  // A person may have been asked about a closed run before the window opened: read back to the oldest such run.
  const personSince = ended.reduce((min, r) => (r.created_at < min ? r.created_at : min), from);
  const [person, started, fallbacks, turns] = await Promise.all([
    fetchAllPaged<PersonStep>((a, b) =>
      admin
        .from("ops_playbook_steps")
        .select("run_id, kind, created_at")
        .eq("org_id", orgId)
        .eq("detail->>playbook", key)
        .or("kind.eq.escalate,outcome.eq.awaiting_confirm")
        .gte("created_at", personSince)
        .lt("created_at", to)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(a, b),
    ).catch((e: Error) => fail("escalations and confirmations", e)),
    fetchAllPaged<StartedRun>((a, b) =>
      admin
        .from("ops_playbook_runs")
        .select("id, subject_kind, subject_id, created_at")
        .eq("org_id", orgId)
        .eq("playbook_key", key)
        .gte("created_at", from) // a reopen follows a close inside the window
        .lt("created_at", reopenUntil)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(a, b),
    ).catch((e: Error) => fail("runs started", e)),
    fetchAllPaged<{ id: string }>((a, b) =>
      admin.from("ops_playbook_steps").select("id").eq("org_id", orgId).eq("detail->>playbook", key).eq("kind", "fallback").gte("created_at", from).lt("created_at", to).order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b),
    ).catch((e: Error) => fail("fallback turns", e)),
    fetchAllPaged<{ ai: { costMicroUsd?: number } | null }>((a, b) =>
      admin.from("ops_playbook_steps").select("ai").eq("org_id", orgId).eq("detail->>playbook", key).eq("kind", "turn").gte("created_at", from).lt("created_at", to).order("created_at", { ascending: true }).order("id", { ascending: true }).range(a, b),
    ).catch((e: Error) => fail("turn cost", e)),
  ]);

  const askedAPerson = new Set(person.map((s) => s.run_id));
  const alone = ended.filter((r) => !askedAPerson.has(r.id));
  const subject = (r: { subject_kind: string; subject_id: string }) => `${r.subject_kind}:${r.subject_id}`;
  const startsBySubject = new Map<string, number[]>();
  for (const r of started) {
    const k = subject(r);
    startsBySubject.set(k, [...(startsBySubject.get(k) ?? []), Date.parse(r.created_at)]);
  }
  const reopened = alone.filter((r) => {
    const closedAt = Date.parse(r.ended_at);
    return (startsBySubject.get(subject(r)) ?? []).some((t) => t > closedAt && t - closedAt <= OPS_REOPEN_WINDOW_MS);
  }).length;

  return {
    closedAlone: alone.filter((r) => r.outcome === "fixed").length,
    closedLegit: alone.filter((r) => r.outcome === "not_a_problem").length,
    escalated: new Set(person.filter((s) => s.kind === "escalate" && s.created_at >= from).map((s) => s.run_id)).size,
    reopened,
    fallbackTurns: fallbacks.length,
    aiCostMicroUsd: turns.reduce((n, r) => n + (Number(r.ai?.costMicroUsd) || 0), 0),
  };
}

/** D-ORC58's figures for each playbook in `keys`, over [from, to) (instants: the carrier's days, converted by the caller). */
export async function readWorkerWeeks(admin: SupabaseClient, orgId: string, keys: readonly string[], from: string, to: string): Promise<Map<string, OpsWorkerWeek>> {
  const [modes, each] = await Promise.all([readOrgModes(admin, orgId), Promise.all(keys.map(async (k) => [k, await readOne(admin, orgId, k, from, to)] as const))]);
  const cap = modes.get("*") ?? null;
  return new Map(each.map(([k, figures]) => [k, { mode: orgPlaybookMode(modes.get(k) ?? null, cap), ...figures }]));
}

/**
 * Q-ORC36's "budget used today" (ORC-R5b): what one playbook's model turns cost since `since` (the carrier's day start)
 * and what every worker's together cost — the org figure is exactly the sum the turn's budget check compares with the
 * ceiling (`readTurnCostSince`: the same steps, the same field), so the Automations row and a `budget` fallback agree.
 */
export async function readAiSpendSince(admin: SupabaseClient, orgId: string, playbookKey: string, since: string): Promise<{ playbookMicroUsd: number; orgMicroUsd: number }> {
  const rows = await fetchAllPaged<{ ai: { costMicroUsd?: number } | null; playbook: string | null }>((a, b) =>
    admin
      .from("ops_playbook_steps")
      .select("ai, playbook:detail->>playbook")
      .eq("org_id", orgId)
      .eq("kind", "turn")
      .gte("created_at", since)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(a, b),
  ).catch((e: Error) => fail("AI spend today", e));
  const cost = (r: { ai: { costMicroUsd?: number } | null }) => Number(r.ai?.costMicroUsd) || 0;
  return { playbookMicroUsd: rows.filter((r) => r.playbook === playbookKey).reduce((n, r) => n + cost(r), 0), orgMicroUsd: rows.reduce((n, r) => n + cost(r), 0) };
}
