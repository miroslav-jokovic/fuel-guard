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
 * ── THE CASE'S OWN PERSON FIRST (D-ORC117, coordinator ruling 2026-12-05) ──────────────────────────────
 * A playbook that knows who owns its case (idling: the truck's own dispatcher) has a ladder whose first rung is
 * two (`ownerFirst`). The owner rung asks `ownerOf`. A person is told alone (`truck_dispatcher`). If there is
 * nobody to tell, the rung rings nobody and the widening is taken at once. The widening tells the role unless a
 * person acted on the case after the owner was told. "Acted" is 0695's own test: a `follow_up_actions` row with an
 * actor. The case history says which happened.
 *
 * Every query is org-scoped: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  ALERT_RELATION_LABELS,
  chunks,
  isSnoozed,
  nextRung,
  playbookOfRuleKey,
  USER_ROLE_LABELS,
  type CaseColourRun,
  type EffectiveEscalation,
  type LadderNotYet,
  type LadderRung,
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
  /** The case's category: which desk its alert reaches and opens (ORC-K6b, `followUpAlertAudience`). */
  category: FollowUpRow["category"];
  /** The bell's title and the e-mail's / text's line. */
  line: string;
  /** D-ORC117: the owner rung's one person (the `truck_dispatcher` relation), told instead of the role; else null. */
  owner: string | null;
}

/**
 * Who owns a case, for its owner rung (D-ORC117): one person, or nobody and why, so the role is told at once.
 * `via` is said in the case's history (`OWNER_WHY`), never shown as a code.
 */
export type LadderOwner = { kind: "user"; userId: string } | { kind: "role"; via: string };

export interface LadderDeps {
  /**
   * The ladder in force for one playbook in this org: its declared rungs with the owner's minutes over
   * them (`effectiveEscalation`, ORC-K4a). Null when the playbook is unknown here — its cases then do not
   * climb, and the run says so once.
   */
  ladderOf(orgId: string, playbookKey: string): Promise<(Omit<EffectiveEscalation, "rungs"> & { rungs: readonly LadderRung[] }) | null>;
  /** The run behind each case, by run id, for its colour (D-ORC9). Missing = the case's colour alone. */
  runsOf(orgId: string, runIds: readonly string[]): Promise<ReadonlyMap<string, CaseColourRun & { vehicleId?: string | null }>>;
  /** D-ORC117: who owns this case, asked only on an owner rung (a ladder `ownerFirst` built). */
  ownerOf(orgId: string, playbookKey: string, run: { vehicleId?: string | null } | null): Promise<LadderOwner>;
  /** Sends one rung's alert to its derived recipients. Throws on failure, so the rung is not written. */
  ring(orgId: string, alert: RungAlert): Promise<RingOutcome>;
}

/** What a rung's alert reached (Q-ORC21). */
export interface RingOutcome {
  /** The routes asked to text somebody about it and NONE of them had a confirmed number. */
  textReachedNobody: boolean;
}

export interface LadderResult {
  cases: number;
  /** Rungs written. */
  climbed: number;
  /** Alerts sent (a rung on a case that is not red is written without one). */
  rang: number;
  /** Rungs taken at once because the rung below texted nobody (Q-ORC21, `nextRung` rule 5b). */
  pulled: number;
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
export function rungLine(r: FollowUpRow, playbookKey: string, afterMin: number, toRole: UserRole, toOwner = false): string {
  const after = afterMin >= 120 && afterMin % 60 === 0 ? `${afterMin / 60} h` : `${afterMin} min`;
  const to = toOwner ? ALERT_RELATION_LABELS.truck_dispatcher.replace(/^The /, "the ") : USER_ROLE_LABELS[toRole];
  return `${subjectWord(r)}: ${playbookWords(playbookKey)} still unresolved after ${after} — escalated to ${to}`;
}

/** Why a case had no own person to tell (D-ORC117), in its history's words; the owners' `via` codes. */
const OWNER_WHY: Record<string, string> = {
  no_load: "the truck has no load",
  no_linked_dispatcher: "its McLeod dispatcher has no 360 login",
  login_idle: "their 360 login has not signed in for 14 days",
  no_truck: "the case names no truck",
  no_owner_rule: "this check names no owner",
};

/**
 * The cases a person acted on after their last rung (D-ORC117's "acknowledged"): a `follow_up_actions` row with an
 * actor — 0695's own test for "a person's decision stands" — written after `escalated_at`. Read only for cases
 * already on a rung, in id slices (`chunks`): an unbounded `.in()` once took the desk down (2026-12-03).
 */
async function actedSinceRung(admin: SupabaseClient, orgId: string, rows: readonly FollowUpRow[]): Promise<Set<string>> {
  const since = new Map(rows.flatMap((r) => (r.escalated_at && (r.escalation_level ?? 0) > 0 ? [[r.id, Date.parse(r.escalated_at)] as const] : [])));
  const out = new Set<string>();
  for (const ids of chunks([...since.keys()])) {
    const { data, error } = await admin.from("follow_up_actions").select("follow_up_id, created_at").eq("org_id", orgId).in("follow_up_id", ids).not("actor_id", "is", null);
    if (error) throw new Error(`follow_up_actions ladder: ${error.message}`);
    for (const a of (data ?? []) as { follow_up_id: string; created_at: string }[]) if (Date.parse(a.created_at) >= since.get(a.follow_up_id)!) out.add(a.follow_up_id);
  }
  return out;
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

/**
 * One org's pass: every open playbook case takes at most one rung — more only while a rung's text reached nobody
 * (Q-ORC21, `climbCase`). Never throws for one case's failure.
 */
export async function climbLadders(admin: SupabaseClient, orgId: string, now: Date, deps: LadderDeps): Promise<LadderResult> {
  const nowMs = now.getTime();
  const rows = await readOpenPlaybookCases(admin, orgId);
  const result: LadderResult = { cases: rows.length, climbed: 0, rang: 0, pulled: 0, failed: 0, notYet: {} };
  if (rows.length === 0) return result;
  const notYet = (why: LadderNotYet | "no_ladder") => (result.notYet[why] = (result.notYet[why] ?? 0) + 1);

  const runIds = [...new Set(rows.flatMap((r) => (r.run_id ? [r.run_id] : [])))];
  const runs = runIds.length > 0 ? await deps.runsOf(orgId, runIds) : new Map<string, CaseColourRun>();
  type Ladder = NonNullable<Awaited<ReturnType<LadderDeps["ladderOf"]>>>;
  const ladders = new Map<string, Ladder | null>();
  const acted = await actedSinceRung(admin, orgId, rows);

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
    await climbCase(admin, orgId, r, playbook, ladder, r.run_id ? (runs.get(r.run_id) ?? null) : null, nowMs, deps, result, notYet, acted.has(r.id));
  }
  return result;
}

/**
 * One case's climb this tick: its next due rung, and — while a rung's text reached nobody (Q-ORC21, rule 5b)
 * — the rung above it at once, up to the top. Each rung is rung, then written, as before; a failure stops
 * this case's climb and the next tick resumes it.
 */
async function climbCase(
  admin: SupabaseClient,
  orgId: string,
  r: FollowUpRow,
  playbook: string,
  ladder: { rungs: readonly LadderRung[] },
  run: (CaseColourRun & { vehicleId?: string | null }) | null,
  nowMs: number,
  deps: LadderDeps,
  result: LadderResult,
  notYet: (why: LadderNotYet | "no_ladder") => void,
  actedSinceRung: boolean,
): Promise<void> {
  const lastAt = new Date(Date.parse(r.last_at)).toISOString();
  const base = {
    status: r.status,
    outcome: r.outcome,
    severity: r.severity,
    dueAt: r.due_at ? new Date(Date.parse(r.due_at)).toISOString() : null,
    snoozed: isSnoozed({ snoozedUntil: r.snoozed_until, snoozedAt: r.snoozed_at, severity: r.severity, lastAt, status: r.status }, nowMs),
    firstAt: r.first_at,
    actedSinceRung,
  };
  let level = r.escalation_level ?? 0;
  let version = r.version;
  let pullForward = false;
  for (;;) {
    const step = nextRung({ ...base, escalationLevel: level, escalatedAt: level === (r.escalation_level ?? 0) ? r.escalated_at : new Date(nowMs).toISOString() }, run, ladder.rungs, nowMs, { pullForward });
    if (!step.take) {
      if (!pullForward) notYet(step.why);
      else if (step.why === "top_of_ladder") console.warn(`[follow-up-ladder] org ${orgId}: case ${r.id} is at the top of its ladder and its last rung's text reached nobody — it went by push and email`);
      return;
    }
    let outcome: RingOutcome = { textReachedNobody: false };
    let who = `${USER_ROLE_LABELS[step.toRole]}, ${step.afterMin} minutes after it was first seen.`;
    try {
      // D-ORC117: the owner rung tells one person, or nobody, and then the role is told at once (the 5b pull).
      const owner = step.audience === "owner" ? await deps.ownerOf(orgId, playbook, run) : null;
      if (owner?.kind === "role") {
        outcome = { textReachedNobody: true };
        who = `the truck's own dispatcher — there is none to tell (${OWNER_WHY[owner.via] ?? owner.via.replace(/_/g, " ")}), so the role is told at once.`;
      } else if (step.ring) {
        const userId = owner?.kind === "user" ? owner.userId : null;
        outcome = await deps.ring(orgId, { caseId: r.id, level: step.level, toRole: step.toRole, severity: r.severity, category: r.category, owner: userId, line: rungLine(r, playbook, step.afterMin, step.toRole, userId !== null) });
        result.rang += 1;
      }
      if (owner?.kind === "user") who = `the truck's own dispatcher only, ${step.afterMin} minutes after it was first seen.`;
      if (step.audience === "widen") who = step.answered ? `${USER_ROLE_LABELS[step.toRole]} not told: a person acted on it after the truck's dispatcher was told.` : `${USER_ROLE_LABELS[step.toRole]}, ${pullForward ? "at once" : `${step.afterMin} minutes after the truck's dispatcher was told and nobody acted`}.`;
      const { data, error } = await admin.rpc("act_on_follow_up_as_policy", {
        p_org_id: orgId,
        p_follow_up_id: r.id,
        p_policy: `policy:${playbook}`,
        p_action: "escalated",
        p_expected_version: version,
        p_escalation_level: step.level,
        p_note: `Rung ${step.level} of ${ladder.rungs.length}: ${who}${pullForward && step.audience === "role" ? " Taken at once: the rung below texted nobody." : ""}`,
      });
      if (error) {
        const code = (error as { code?: string }).code;
        // WD013: a person acted meanwhile; the rung is still due and the next tick takes it (its alert deduped).
        // WD018: a person set it aside meanwhile; the alert above has gone for a case now set aside.
        result.failed += 1;
        console.warn(`[follow-up-ladder] org ${orgId}: rung ${step.level} on case ${r.id} not written (${code ?? "error"}): ${error.message}${step.ring && code === "WD018" ? " — its alert was already sent" : ""}`);
        return;
      }
      result.climbed += 1;
      if (pullForward) result.pulled += 1;
      const written = (data as { version?: unknown } | null)?.version;
      version = typeof written === "number" ? written : version + 1;
    } catch (e) {
      result.failed += 1;
      console.error(`[follow-up-ladder] org ${orgId}: rung ${step.level} on case ${r.id} failed —`, e instanceof Error ? e.message : e);
      return;
    }
    level = step.level;
    pullForward = outcome.textReachedNobody;
    if (!pullForward) return;
    console.warn(`[follow-up-ladder] org ${orgId}: rung ${step.level} on case ${r.id} texted nobody (no confirmed number); the next rung is taken now`);
  }
}
