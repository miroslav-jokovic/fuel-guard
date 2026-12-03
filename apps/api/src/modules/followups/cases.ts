/**
 * A playbook's case: open one, attach a signal to the one already open, or re-open the playbook's own close —
 * the dedup and grouping rule of OPERATIONS-ORCHESTRATOR-PLAN D-ORC8, in one place (ORC-C2).
 *
 *   1. One open case per (org, rule, subject kind, subject key) — 0653's unique index. A new signal for an
 *      open case ATTACHES: its count goes up, its last time moves, its severity only rises. Never a new case.
 *   2. No open case, and the last close of the same problem was the PLAYBOOK's own (its recheck proved it
 *      fixed), inside the rule's window → that case is RE-OPENED (`act_on_follow_up_as_policy`, 0695) and the
 *      signal attaches to it. The history stays one case, as the office would tell it: "it came back".
 *   3. Otherwise — no case ever, a person closed the last one, or the window has passed — a NEW case opens. A
 *      person's close is never undone (incident.io's "auto-close only untouched"; a resolved alert must not
 *      silently reverse a human's decision).
 *
 * Two runners racing to open the same case meet at the unique index: the loser re-reads and attaches, so
 * one problem is still one case.
 *
 * Every query here is org-scoped: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  FOLLOW_UP_SEVERITY_RANK,
  type FollowUpCategory,
  type FollowUpSeverity,
  type FollowUpSourceKind,
  type FollowUpSubject,
} from "@silvicom/shared";

export interface PlaybookSignal {
  orgId: string;
  /** The playbook's rule key, e.g. `play:tires` — the case's `rule_key`. */
  ruleKey: string;
  /**
   * `policy:<playbook>` — who acts when the case is re-opened (AI-NATIVE §10). Null for a case no policy works (a
   * driver's STOP, Q-ORC22): nothing re-opens it, so after a close the next signal opens a new case.
   */
  policy: string | null;
  category: FollowUpCategory;
  /** D-ORC12: a critical signal is `urgent`. */
  severity: FollowUpSeverity;
  subjectKind: FollowUpSubject;
  /** Samsara's id for a unit or driver, the canonical card id, or the connector's name (0695). */
  subjectKey: string;
  subjectName: string | null;
  /** The signal row (D-ORC7); null for an engine case that has none (D-ORC40, e.g. a limit breach). */
  source: { kind: FollowUpSourceKind; id: string } | null;
  runId: string | null;
  /** When the signal happened. */
  at: string;
  /** The rule's window: a playbook may re-open its own close this many days back (D-ORC8). */
  windowDays: number;
}

export type CaseOutcome = { caseId: string; how: "opened" | "attached" | "reopened" };

interface OpenRow {
  id: string;
  severity: FollowUpSeverity;
  warning_count: number;
  last_at: string;
  version: number;
  run_id: string | null;
}

const higher = (a: FollowUpSeverity, b: FollowUpSeverity) => (FOLLOW_UP_SEVERITY_RANK[a] <= FOLLOW_UP_SEVERITY_RANK[b] ? a : b);

async function readOpen(admin: SupabaseClient, s: PlaybookSignal): Promise<OpenRow | null> {
  const { data, error } = await admin
    .from("follow_ups")
    .select("id, severity, warning_count, last_at, version, run_id")
    .eq("org_id", s.orgId)
    .eq("rule_key", s.ruleKey)
    .eq("subject_kind", s.subjectKind)
    .eq("subject_samsara_id", s.subjectKey)
    .neq("status", "closed")
    .maybeSingle();
  if (error) throw new Error(`follow_ups open case: ${error.message}`);
  return (data as OpenRow | null) ?? null;
}

async function attach(admin: SupabaseClient, s: PlaybookSignal, c: OpenRow): Promise<void> {
  const lastMs = Math.max(Date.parse(c.last_at), Date.parse(s.at));
  const { error } = await admin
    .from("follow_ups")
    .update({
      warning_count: c.warning_count + 1,
      last_at: new Date(lastMs).toISOString(),
      severity: higher(c.severity, s.severity),
      // The run now working it: a re-opened case is worked by the run that saw it come back.
      run_id: s.runId ?? c.run_id,
      updated_at: new Date().toISOString(),
    })
    .eq("id", c.id)
    .eq("org_id", s.orgId)
    .neq("status", "closed");
  if (error) throw new Error(`follow_ups attach: ${error.message}`);
}

/** The newest close of the same problem, when it is the playbook's own and inside the window. */
async function readOwnRecentClose(admin: SupabaseClient, s: PlaybookSignal, nowMs: number): Promise<{ id: string; version: number } | null> {
  const { data, error } = await admin
    .from("follow_ups")
    .select("id, version, closed_by_policy, closed_at")
    .eq("org_id", s.orgId)
    .eq("rule_key", s.ruleKey)
    .eq("subject_kind", s.subjectKind)
    .eq("subject_samsara_id", s.subjectKey)
    .eq("status", "closed")
    .order("closed_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`follow_ups last close: ${error.message}`);
  const last = data as { id: string; version: number; closed_by_policy: string | null; closed_at: string } | null;
  if (!last || !last.closed_by_policy) return null; // never closed, or a person closed it: a new case
  if (Date.parse(last.closed_at) < nowMs - s.windowDays * 86_400_000) return null;
  return { id: last.id, version: last.version };
}

/**
 * The same run's signal arriving again (a replayed `followups.open_case`, ORC-C4): the open case is already
 * that run's and has seen this moment or a later one. Counting it again would make one stop "warned twice".
 * A different run, or a later signal of the same run, is new and attaches (D-ORC8).
 */
const alreadyCounted = (s: PlaybookSignal, c: OpenRow): boolean => s.runId !== null && c.run_id === s.runId && Date.parse(c.last_at) >= Date.parse(s.at);

export async function openOrAttachCase(admin: SupabaseClient, s: PlaybookSignal, nowMs = Date.now()): Promise<CaseOutcome> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const open = await readOpen(admin, s);
    if (open) {
      if (!alreadyCounted(s, open)) await attach(admin, s, open);
      return { caseId: open.id, how: "attached" };
    }

    const own = s.policy === null ? null : await readOwnRecentClose(admin, s, nowMs);
    if (own) {
      const { error } = await admin.rpc("act_on_follow_up_as_policy", {
        p_org_id: s.orgId,
        p_follow_up_id: own.id,
        p_policy: s.policy,
        p_action: "reopened",
        p_expected_version: own.version,
        p_reopen_window_days: s.windowDays,
      });
      const code = (error as { code?: string } | null)?.code;
      if (!error) {
        const reopened = await readOpen(admin, s);
        if (reopened) await attach(admin, s, reopened);
        return { caseId: own.id, how: "reopened" };
      }
      // WD013: a person acted on it meanwhile; WD018: another runner opened the problem first. Read again.
      if (code !== "WD013" && code !== "WD018") throw new Error(`follow_ups reopen: ${error.message}`);
      continue;
    }

    const { data, error } = await admin
      .from("follow_ups")
      .insert({
        org_id: s.orgId,
        rule_key: s.ruleKey,
        category: s.category,
        severity: s.severity,
        subject_kind: s.subjectKind,
        subject_samsara_id: s.subjectKey,
        subject_name: s.subjectName,
        status: "new",
        warning_count: 1,
        active_count: 1,
        first_at: s.at,
        last_at: s.at,
        source_kind: s.source?.kind ?? null,
        source_id: s.source?.id ?? null,
        run_id: s.runId,
      })
      .select("id")
      .single();
    if (!error) return { caseId: String((data as { id: string }).id), how: "opened" };
    if ((error as { code?: string }).code !== "23505") throw new Error(`follow_ups open: ${error.message}`);
    // Another runner opened it between the read and the insert: attach to theirs.
  }
  throw new Error(`follow_ups: could not open or attach ${s.ruleKey} for ${s.subjectKind} ${s.subjectKey}`);
}
