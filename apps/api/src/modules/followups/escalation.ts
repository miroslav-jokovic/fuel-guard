/**
 * The escalation ladder's effects (OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, ORC-C3): for each open case a
 * playbook opened, take the next rung when it is due — ring the rung's people, then write the rung through
 * the playbook's one door, `act_on_follow_up_as_policy` (0695). The decision is the pure `nextRung`
 * (packages/shared/src/followUpEscalation.ts); this file only reads, rings and writes.
 *
 * ── WHY RING FIRST, THEN WRITE ─────────────────────────────────────────────────────────────────────
 * Both halves are once-only on their own: the alert's dedupe key is `follow_up:<case>:rung:<n>`, so a
 * person is told once per rung however often it is sent (`notify`'s ledger, 0432; the delivery ledger for
 * the text, 0598), and the door makes a rung at or below the case's level a no-op. What the ORDER decides is
 * which crash is harmless. Written first, a process that dies before the alert leaves the case on rung n
 * with nobody told, and `nextRung` never offers rung n again — the ladder would climb in silence. Rung
 * first, a death before the write means the next tick finds the rung still due, rings again (deduped:
 * nobody hears it twice) and writes it. The cost is one case: a person sets it aside in the seconds between
 * the alert and the write, the door refuses (WD018), and the alert has gone for a case now set aside. That
 * is said in the log, never hidden.
 *
 * ── WHO HEARS IT ───────────────────────────────────────────────────────────────────────────────────
 * The `follow_up_urgent` alert (followUpAlerts.ts) through messaging's one sender, `sendAlerts`: the rung's
 * role and, for a critical case, the on-call list (Q-ORC12), as relations, filtered by the section × role
 * matrix and the carrier's own Permissions page, with the carrier's routes on Settings › Notifications
 * (0598). No list of people is written here.
 *
 * Every query is org-scoped: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  isSnoozed,
  nextRung,
  playbookOfRuleKey,
  USER_ROLE_LABELS,
  type CaseColourRun,
  type EffectiveEscalation,
  type LadderNotYet,
  type UserRole,
} from "@silvicom/shared";
import { FOLLOW_UP_COLUMNS, type FollowUpRow } from "./lines.js";

/**
 * A page of open playbook cases. An open desk is ~22 new lines a working day and a playbook's cases are a
 * fraction, so one page is the usual answer — but it is a PAGE, not a cap: until 2026-12-03 this was a bare
 * `limit(500)` with no order, so a 501st case was silently never escalated, and which 500 were read was
 * whatever order Postgres returned (orchestrator-log 2026-12-03-orc-fix-alerts.md, finding 5).
 */
export const LADDER_PAGE = 500;

/** One rung's alert, as the ring dependency is handed it. */
export interface RungAlert {
  caseId: string;
  level: number;
  toRole: UserRole;
  severity: FollowUpRow["severity"];
  /** Which desk lists the case, so the alert reaches that desk's people (`followUpCaseScopes`, D-ORC41). */
  category: FollowUpRow["category"];
  /** The bell's title and the e-mail's / text's line. */
  line: string;
}

export interface LadderDeps {
  /**
   * The ladder in force for one playbook in this org: its declared rungs with the owner's minutes over
   * them (`effectiveEscalation`, ORC-K4a). Null when the playbook is unknown here — its cases then do not
   * climb, and the run says so once.
   */
  ladderOf(orgId: string, playbookKey: string): Promise<EffectiveEscalation | null>;
  /** The run behind each case, by run id, for its colour (D-ORC9). Missing = the case's colour alone. */
  runsOf(orgId: string, runIds: readonly string[]): Promise<ReadonlyMap<string, CaseColourRun>>;
  /** Sends one rung's alert to its derived recipients. Throws on failure, so the rung is not written. */
  ring(orgId: string, alert: RungAlert): Promise<void>;
}

export interface LadderResult {
  cases: number;
  /** Rungs written. */
  climbed: number;
  /** Alerts sent (a rung on a case that is not red is written without one). */
  rang: number;
  /** Rungs the door refused or a ring that failed; each is logged with its case. */
  failed: number;
  /** Why the rest did not climb this tick. */
  notYet: Partial<Record<LadderNotYet | "no_ladder", number>>;
}

const subjectWord = (r: FollowUpRow): string => {
  const name = r.subject_name ?? r.subject_samsara_id;
  if (r.subject_kind === "truck") return `Truck ${name}`;
  if (r.subject_kind === "trailer") return `Trailer ${name}`;
  if (r.subject_kind === "card") return `Card ${name}`;
  if (r.subject_kind === "connector") return `The ${name} feed`;
  return name;
};
const playbookWords = (key: string) => key.replace(/_/g, " ");

/** "Truck 765: idling still unresolved after 30 min — escalated to Fleet manager". */
export function rungLine(r: FollowUpRow, playbookKey: string, afterMin: number, toRole: UserRole): string {
  const after = afterMin >= 120 && afterMin % 60 === 0 ? `${afterMin / 60} h` : `${afterMin} min`;
  return `${subjectWord(r)}: ${playbookWords(playbookKey)} still unresolved after ${after} — escalated to ${USER_ROLE_LABELS[toRole]}`;
}

/**
 * Every open playbook case of the org, oldest problem first (`first_at` — the ladder's own clock, so the
 * longest-waiting case is the first to climb), `id` breaking ties so the order is total and the pages are
 * stable. All pages are read BEFORE any rung is written, so this tick's writes cannot shift a page; a case
 * a person closes between two page reads moves the rest by one, and the case skipped that way is taken on
 * the next tick, a minute later.
 */
async function readOpenPlaybookCases(admin: SupabaseClient, orgId: string): Promise<FollowUpRow[]> {
  const out: FollowUpRow[] = [];
  for (let from = 0; ; from += LADDER_PAGE) {
    const { data, error } = await admin
      .from("follow_ups")
      .select(FOLLOW_UP_COLUMNS)
      .eq("org_id", orgId)
      .neq("status", "closed")
      .like("rule_key", "play:%")
      .order("first_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + LADDER_PAGE - 1);
    if (error) throw new Error(`follow_ups ladder: ${error.message}`);
    const page = (data ?? []) as unknown as FollowUpRow[];
    out.push(...page);
    if (page.length < LADDER_PAGE) return out;
  }
}

/** One org's pass: every open playbook case takes at most one rung. Never throws for one case's failure. */
export async function climbLadders(admin: SupabaseClient, orgId: string, now: Date, deps: LadderDeps): Promise<LadderResult> {
  const nowMs = now.getTime();
  const rows = await readOpenPlaybookCases(admin, orgId);
  const result: LadderResult = { cases: rows.length, climbed: 0, rang: 0, failed: 0, notYet: {} };
  if (rows.length === 0) return result;
  const notYet = (why: LadderNotYet | "no_ladder") => (result.notYet[why] = (result.notYet[why] ?? 0) + 1);

  const runIds = [...new Set(rows.flatMap((r) => (r.run_id ? [r.run_id] : [])))];
  const runs = runIds.length > 0 ? await deps.runsOf(orgId, runIds) : new Map<string, CaseColourRun>();
  const ladders = new Map<string, EffectiveEscalation | null>();

  for (const r of rows) {
    const playbook = playbookOfRuleKey(r.rule_key);
    if (!playbook) continue; // `play:` with no valid key: not a playbook's case
    if (!ladders.has(playbook)) {
      const ladder = await deps.ladderOf(orgId, playbook);
      if (ladder?.ignored) console.warn(`[follow-up-ladder] org ${orgId}: the owner's minutes for ${playbook} no longer fit its ladder (${ladder.ignored}); the declared minutes are used`);
      if (!ladder) console.warn(`[follow-up-ladder] org ${orgId}: no ladder for playbook ${playbook}; its cases do not escalate`);
      ladders.set(playbook, ladder);
    }
    const ladder = ladders.get(playbook);
    if (!ladder) {
      notYet("no_ladder");
      continue;
    }
    const lastAt = new Date(Date.parse(r.last_at)).toISOString();
    const step = nextRung(
      {
        status: r.status,
        outcome: r.outcome,
        severity: r.severity,
        dueAt: r.due_at ? new Date(Date.parse(r.due_at)).toISOString() : null,
        escalationLevel: r.escalation_level ?? 0,
        snoozed: isSnoozed({ snoozedUntil: r.snoozed_until, snoozedAt: r.snoozed_at, severity: r.severity, lastAt, status: r.status }, nowMs),
        firstAt: r.first_at,
      },
      r.run_id ? (runs.get(r.run_id) ?? null) : null,
      ladder.rungs,
      nowMs,
    );
    if (!step.take) {
      notYet(step.why);
      continue;
    }

    try {
      if (step.ring) {
        await deps.ring(orgId, { caseId: r.id, level: step.level, toRole: step.toRole, severity: r.severity, category: r.category, line: rungLine(r, playbook, step.afterMin, step.toRole) });
        result.rang += 1;
      }
      const { error } = await admin.rpc("act_on_follow_up_as_policy", {
        p_org_id: orgId,
        p_follow_up_id: r.id,
        p_policy: `policy:${playbook}`,
        p_action: "escalated",
        p_expected_version: r.version,
        p_escalation_level: step.level,
        p_note: `Rung ${step.level} of ${ladder.rungs.length}: ${USER_ROLE_LABELS[step.toRole]}, ${step.afterMin} minutes after it was first seen.`,
      });
      if (error) {
        const code = (error as { code?: string }).code;
        // WD013: a person acted meanwhile; the rung is still due and the next tick takes it (its alert deduped).
        // WD018: a person set it aside meanwhile; the alert above has gone for a case now set aside.
        result.failed += 1;
        console.warn(`[follow-up-ladder] org ${orgId}: rung ${step.level} on case ${r.id} not written (${code ?? "error"}): ${error.message}${step.ring && code === "WD018" ? " — its alert was already sent" : ""}`);
        continue;
      }
      result.climbed += 1;
    } catch (e) {
      result.failed += 1;
      console.error(`[follow-up-ladder] org ${orgId}: rung ${step.level} on case ${r.id} failed —`, e instanceof Error ? e.message : e);
    }
  }
  return result;
}
