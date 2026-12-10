/**
 * The warning desk's lines (WARNING-DESK-PLAN WD4, D-WD6/D-WD12/D-WD15): `follow_ups` rows joined —
 * when the line is DRAWN — to the roster (unit number, who to call, their phone) and to the rule
 * catalogue (its label), with the two derived states computed then and never stored.
 *
 * The roster is read through its exported `readSamsaraSubjects` (D-ARC3); this module never selects a
 * roster table. Every query here is org-scoped: the API reads with the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  caseColour,
  cantReachDriver,
  FOLLOW_UP_CATEGORIES,
  compareFollowUps,
  isSnoozed,
  looksFixed,
  driverStopCaseLabel,
  playbookCaseLabel,
  warnedAfterContact,
  type CaseColourRun,
  type FollowUpCategory,
  type FollowUpLine,
  type FollowUpOutcome,
  type FollowUpOutcomeCode,
  type FollowUpSnoozeReason,
  type FollowUpRule,
  type FollowUpSeverity,
  type FollowUpSourceKind,
  type FollowUpStatus,
  type FollowUpSubject,
} from "@silvicom/shared";
import { mapChunks } from "../../lib/paging.js";
import type { SamsaraSubjects } from "../roster/index.js";

export interface FollowUpRow {
  id: string;
  rule_key: string;
  category: FollowUpCategory;
  severity: FollowUpSeverity;
  subject_kind: FollowUpSubject;
  subject_samsara_id: string;
  subject_name: string | null;
  driver_samsara_id: string | null;
  driver_name: string | null;
  status: FollowUpStatus;
  outcome: FollowUpOutcome | null;
  warning_count: number;
  active_count: number;
  first_at: string;
  last_at: string;
  contacted_at: string | null;
  closed_at: string | null;
  assignee_id: string | null;
  version: number;
  // 0665 (WARNING-DESK-V2-PLAN B1)
  due_at: string | null;
  snoozed_until: string | null;
  snoozed_at: string | null;
  snooze_reason: FollowUpSnoozeReason | null;
  outcome_code: FollowUpOutcomeCode | null;
  // 0695 (OPERATIONS-ORCHESTRATOR-PLAN ORC-C1)
  source_kind: FollowUpSourceKind | null;
  source_id: string | null;
  run_id: string | null;
  escalation_level: number;
  escalated_at: string | null;
  closed_by_policy: string | null;
}

export const FOLLOW_UP_COLUMNS =
  "id, rule_key, category, severity, subject_kind, subject_samsara_id, subject_name, driver_samsara_id, driver_name, status, outcome, " +
  "warning_count, active_count, first_at, last_at, contacted_at, closed_at, assignee_id, version, " +
  "due_at, snoozed_until, snoozed_at, snooze_reason, outcome_code, " +
  "source_kind, source_id, run_id, escalation_level, escalated_at, closed_by_policy";

/** The Closed filter's length: a desk looks back over the last few weeks, not the year. */
export const CLOSED_LIMIT = 200;
/** An open desk is ~22 new lines a working day (plan §1.6); this is a guard, not a page size. */
const OPEN_LIMIT = 2000;

export interface ListFilter {
  categories: readonly FollowUpCategory[];
  closed: boolean;
  mineOf: string | null;
  /** Only this severity: the on-call tab lists the other desks' URGENT cases (D-ORC41). */
  severity?: FollowUpSeverity;
}

export async function readFollowUpRows(admin: SupabaseClient, orgId: string, f: ListFilter): Promise<FollowUpRow[]> {
  if (f.categories.length === 0) return [];
  let q = admin.from("follow_ups").select(FOLLOW_UP_COLUMNS).eq("org_id", orgId).in("category", [...f.categories]);
  q = f.closed ? q.eq("status", "closed") : q.neq("status", "closed");
  if (f.mineOf) q = q.eq("assignee_id", f.mineOf);
  if (f.severity) q = q.eq("severity", f.severity);
  const { data, error } = await (f.closed ? q.order("closed_at", { ascending: false }).limit(CLOSED_LIMIT) : q.limit(OPEN_LIMIT));
  if (error) throw new Error(`follow_ups list: ${error.message}`);
  return (data ?? []) as unknown as FollowUpRow[];
}

/**
 * Open follow-ups per category, for the tab badges — the caller's visible categories only. `severity` narrows
 * it to the on-call tab's urgent cases (D-ORC41).
 */
export async function countOpenByCategory(
  admin: SupabaseClient,
  orgId: string,
  categories: readonly FollowUpCategory[],
  severity?: FollowUpSeverity,
): Promise<Record<FollowUpCategory, number>> {
  const counts = Object.fromEntries(FOLLOW_UP_CATEGORIES.map((c) => [c, 0])) as Record<FollowUpCategory, number>;
  if (categories.length === 0) return counts;
  let q = admin.from("follow_ups").select("category").eq("org_id", orgId).neq("status", "closed").in("category", [...categories]);
  if (severity) q = q.eq("severity", severity);
  const { data, error } = await q.limit(OPEN_LIMIT);
  if (error) throw new Error(`follow_ups counts: ${error.message}`);
  for (const r of (data ?? []) as { category: FollowUpCategory }[]) counts[r.category] += 1;
  return counts;
}

export async function readFollowUpRow(admin: SupabaseClient, orgId: string, id: string): Promise<FollowUpRow | null> {
  const { data, error } = await admin.from("follow_ups").select(FOLLOW_UP_COLUMNS).eq("org_id", orgId).eq("id", id).maybeSingle();
  if (error) throw new Error(`follow_ups read: ${error.message}`);
  return (data as unknown as FollowUpRow | null) ?? null;
}

/**
 * The rows the urgent bell names (WD6). Org-scoped; ids the org does not own come back as nothing. In
 * `mapChunks`, as `readRecentCalls` below must be: an urgent storm is the day this list is longest.
 */
export async function readFollowUpsByIds(admin: SupabaseClient, orgId: string, ids: readonly string[]): Promise<FollowUpRow[]> {
  if (ids.length === 0) return [];
  const parts = await mapChunks([...new Set(ids)], async (chunk) => {
    const { data, error } = await admin.from("follow_ups").select(FOLLOW_UP_COLUMNS).eq("org_id", orgId).in("id", chunk);
    if (error) throw new Error(`follow_ups bell: ${error.message}`);
    return (data ?? []) as unknown as FollowUpRow[];
  });
  return parts.flat();
}

/** The Samsara ids a set of lines needs the roster to resolve. */
export function subjectIdsOf(rows: readonly FollowUpRow[]): { vehicleSamsaraIds: string[]; trailerSamsaraIds: string[]; driverSamsaraIds: string[] } {
  const vehicles = new Set<string>();
  const trailers = new Set<string>();
  const drivers = new Set<string>();
  for (const r of rows) {
    if (r.subject_kind === "truck") vehicles.add(r.subject_samsara_id);
    if (r.subject_kind === "trailer") trailers.add(r.subject_samsara_id);
    if (r.subject_kind === "driver") drivers.add(r.subject_samsara_id);
    if (r.driver_samsara_id) drivers.add(r.driver_samsara_id);
  }
  return { vehicleSamsaraIds: [...vehicles], trailerSamsaraIds: [...trailers], driverSamsaraIds: [...drivers] };
}

/**
 * Who the line says to call (D-WD15), and which record said so.
 *  · a driver's problem — that driver;
 *  · a truck's — the driver Samsara has on the truck NOW, else the one Samsara named on the warning;
 *  · a trailer's — the truck it is paired with now, then that truck's driver ("trailer pairing").
 * A Samsara name the roster cannot match is still shown, with no phone — never a guess dressed as a fact.
 * A login the roster marks as shared (0667, Q-WD17) is nobody to call: a truck whose current driver is
 * the shop's login falls back to the person Samsara named on the warning, and when that is the shared
 * login too — or the warning's name is unmatched text, which is then most likely that same login — the
 * line names nobody rather than a person who does not exist.
 */
function whoToCall(r: FollowUpRow, s: SamsaraSubjects): Pick<FollowUpLine, "truck" | "trailer" | "driver" | "inRoster"> {
  // A card or a data feed is nobody's unit and nobody to call: the office works it (D-ORC7). It is no roster
  // row, so "not in roster" would be a false alarm. A repair bill (0747, D-RW49) is the same: a shop's bill the
  // matcher could not place on a unit we trust, keyed by its ledger row — no truck to name, no driver to call
  // (lane B audit B#4: it read "<shop #inv> (not in roster)" in the Truck column).
  if (r.subject_kind === "card" || r.subject_kind === "connector" || r.subject_kind === "repair_bill") {
    return { inRoster: true, truck: null, trailer: null, driver: null };
  }
  if (r.subject_kind === "driver") {
    const d = s.driversBySamsaraId.get(r.subject_samsara_id);
    // A driver line opened before the login was flagged (evaluateFollowUps opens none after) names nobody.
    if (d?.sharedLogin) return { inRoster: true, truck: null, trailer: null, driver: null };
    return {
      inRoster: !!d,
      truck: null,
      trailer: null,
      driver: d
        ? { id: d.id, name: d.name, phone: d.phone, source: "samsara" }
        : r.subject_name || r.driver_name
          ? { id: null, name: (r.subject_name ?? r.driver_name)!, phone: null, source: "samsara" }
          : null,
    };
  }
  const trailer = r.subject_kind === "trailer" ? s.trailersBySamsaraId.get(r.subject_samsara_id) : undefined;
  const truck = r.subject_kind === "truck" ? s.trucksBySamsaraId.get(r.subject_samsara_id) : trailer?.vehicleId ? s.trucksById.get(trailer.vehicleId) : undefined;
  const heldBy = truck?.driverId ? s.driversById.get(truck.driverId) : undefined;
  const namedBy = r.driver_samsara_id ? s.driversBySamsaraId.get(r.driver_samsara_id) : undefined;
  const holder = heldBy?.sharedLogin ? undefined : heldBy;
  const named = namedBy?.sharedLogin ? undefined : namedBy;
  const sawSharedLogin = !!heldBy?.sharedLogin || !!namedBy?.sharedLogin;
  const source = r.subject_kind === "trailer" ? ("trailer_pairing" as const) : ("samsara" as const);
  let driver: FollowUpLine["driver"] = null;
  if (holder) driver = { id: holder.id, name: holder.name, phone: holder.phone, source };
  else if (r.subject_kind === "truck" && named) driver = { id: named.id, name: named.name, phone: named.phone, source: "samsara" };
  else if (r.subject_kind === "truck" && r.driver_name && !sawSharedLogin) driver = { id: null, name: r.driver_name, phone: null, source: "samsara" };
  return {
    inRoster: r.subject_kind === "trailer" ? !!trailer : !!truck,
    truck: truck ? { id: truck.id, number: truck.unitNumber } : null,
    trailer: r.subject_kind === "trailer" ? { id: trailer?.id ?? null, number: trailer?.unitNumber ?? r.subject_name ?? "Trailer" } : null,
    driver,
  };
}

/**
 * What a line needs from outside its own row to draw the workflow (D-WD22, D-WD23): who the office members
 * are (the assignee's name), and the recent call record of each line ("can't reach the driver").
 */
export interface LineContext {
  names: ReadonlyMap<string, string>;
  recentCalls: ReadonlyMap<string, readonly { action: string; at: string }[]>;
  /**
   * The playbook run behind each case, by `run_id`, for its colour (D-ORC9), read through ops' index
   * (`readCaseRuns`, caseDetail.ts → `readRunsForCases`, ORC-K4a). A rule line has no run; a case whose run
   * is absent is coloured from the case alone.
   */
  runs?: ReadonlyMap<string, CaseColourRun>;
}

const iso = (v: string | null) => (v ? new Date(Date.parse(v)).toISOString() : null);

export function toLine(
  r: FollowUpRow,
  rules: ReadonlyMap<string, FollowUpRule>,
  s: SamsaraSubjects,
  callerId: string,
  nowMs: number,
  ctx: LineContext,
): FollowUpLine {
  const rule = rules.get(r.rule_key);
  const firstAt = new Date(Date.parse(r.first_at)).toISOString();
  const lastAt = new Date(Date.parse(r.last_at)).toISOString();
  const open = r.status !== "closed";
  const who = whoToCall(r, s);
  return {
    id: r.id,
    ruleKey: r.rule_key,
    // A rule Samsara no longer lists (its configuration deleted) keeps its lines readable; a playbook's case
    // has no rule here and is titled by its playbook (ORC-C4).
    ruleLabel: rule?.label ?? playbookCaseLabel(r.rule_key) ?? driverStopCaseLabel(r.rule_key) ?? "Samsara alert",
    windowDays: rule?.windowDays ?? 7,
    category: r.category,
    severity: r.severity,
    status: r.status,
    outcome: r.outcome,
    subjectKind: r.subject_kind,
    subjectName: r.subject_name,
    ...who,
    warningCount: r.warning_count,
    firstAt,
    lastAt,
    contactedAt: r.contacted_at ? new Date(Date.parse(r.contacted_at)).toISOString() : null,
    closedAt: r.closed_at ? new Date(Date.parse(r.closed_at)).toISOString() : null,
    mine: r.assignee_id === callerId,
    looksFixed: open && looksFixed(r.active_count, lastAt, nowMs),
    warnedAgain: open && warnedAfterContact(lastAt, r.contacted_at),
    version: r.version,
    ...workflowOf(r, who, lastAt, open, nowMs, ctx),
    ...caseOf(r, lastAt, nowMs, ctx),
  };
}

/** The case half of a line (0695, D-ORC7–D-ORC9): its colour, where it came from, its run and its ladder. */
export function caseOf(r: FollowUpRow, lastAt: string, nowMs: number, ctx: LineContext): Pick<FollowUpLine, "colour" | "colourReason" | "source" | "runId" | "escalationLevel" | "escalatedAt" | "closedByPolicy"> {
  const open = r.status !== "closed";
  const run = r.run_id ? (ctx.runs?.get(r.run_id) ?? null) : null;
  const verdict = caseColour(
    {
      status: r.status,
      outcome: r.outcome,
      severity: r.severity,
      dueAt: open ? iso(r.due_at) : null,
      escalationLevel: r.escalation_level ?? 0,
      snoozed: isSnoozed({ snoozedUntil: r.snoozed_until, snoozedAt: r.snoozed_at, severity: r.severity, lastAt, status: r.status }, nowMs),
    },
    run,
    nowMs,
  );
  return {
    colour: verdict.colour,
    colourReason: verdict.reason,
    source: r.source_kind && r.source_id ? { kind: r.source_kind, id: r.source_id } : null,
    runId: r.run_id ?? null,
    escalationLevel: r.escalation_level ?? 0,
    escalatedAt: iso(r.escalated_at ?? null),
    closedByPolicy: r.closed_by_policy ?? null,
  };
}

/** The workflow half of a line (0665): owner, call back, snooze, outcome, and the person a call reaches. */
function workflowOf(
  r: FollowUpRow,
  who: Pick<FollowUpLine, "driver" | "inRoster">,
  lastAt: string,
  open: boolean,
  nowMs: number,
  ctx: LineContext,
): Pick<FollowUpLine, "assignee" | "dueAt" | "callBackDue" | "cantReach" | "snoozedUntil" | "snoozeReason" | "snoozed" | "outcomeCode" | "personKey"> {
  const dueAt = open ? iso(r.due_at) : null;
  return {
    assignee: r.assignee_id ? { id: r.assignee_id, name: ctx.names.get(r.assignee_id) ?? "A former member" } : null,
    dueAt,
    callBackDue: dueAt !== null && Date.parse(dueAt) <= nowMs,
    cantReach: open && cantReachDriver(ctx.recentCalls.get(r.id) ?? [], nowMs),
    snoozedUntil: open ? iso(r.snoozed_until) : null,
    snoozeReason: open ? (r.snooze_reason ?? null) : null,
    snoozed: isSnoozed({ snoozedUntil: r.snoozed_until, snoozedAt: r.snoozed_at, severity: r.severity, lastAt, status: r.status }, nowMs),
    outcomeCode: r.outcome_code ?? null,
    // The By driver view's key (D-WD26): the roster driver when known, else Samsara's id for them. A line
    // that names nobody — a shared login among them (0667) — groups under no person: a driver line the
    // roster matched but `whoToCall` refused is a shared login, so it never falls through to Samsara's id.
    personKey: who.driver?.id
      ? `driver:${who.driver.id}`
      : r.driver_samsara_id && who.driver
        ? `samsara:${r.driver_samsara_id}`
        : r.subject_kind === "driver" && !who.inRoster
          ? `samsara:${r.subject_samsara_id}`
          : null,
  };
}

/**
 * The No answer / Called record of each open line in the last two days — enough for "can't reach".
 *
 * ── IN THE HOUSE'S `.in()` CHUNKS, NEVER ONE LIST OF EVERY OPEN LINE ───────────────────────────
 * This read once sent every open line's id in one URL. On 2026-12-03 production crossed ~395 open lines,
 * the URL passed ~15.8 KB, and PostgREST's answer came back with headers over Node 22's 16 KB limit: undici
 * refused it (`UND_ERR_HEADERS_OVERFLOW`, surfaced as "fetch failed"), and the whole desk — every tab, since
 * the list endpoint awaits this read — answered 500 for every user. Nothing had changed in the code; the
 * desk had simply grown. `mapChunks` (IN_LIST_CHUNK, 50 ids, ~2 KB) is the rule every other id-list read in
 * the API already follows.
 */
export async function readRecentCalls(admin: SupabaseClient, orgId: string, ids: readonly string[], nowMs: number): Promise<Map<string, { action: string; at: string }[]>> {
  const out = new Map<string, { action: string; at: string }[]>();
  if (ids.length === 0) return out;
  const since = new Date(nowMs - 2 * 86_400_000).toISOString();
  const parts = await mapChunks([...new Set(ids)], async (chunk) => {
    const { data, error } = await admin
      .from("follow_up_actions")
      .select("follow_up_id, action, created_at")
      .eq("org_id", orgId)
      .in("follow_up_id", chunk)
      .in("action", ["no_answer", "called", "sent_to_shop"])
      .gte("created_at", since);
    if (error) throw new Error(`follow_up_actions recent: ${error.message}`);
    return (data ?? []) as { follow_up_id: string; action: string; created_at: string }[];
  });
  for (const a of parts.flat()) {
    const list = out.get(a.follow_up_id) ?? [];
    list.push({ action: a.action, at: a.created_at });
    out.set(a.follow_up_id, list);
  }
  return out;
}

/** The same problem's closed lines in the last 90 days, newest first (D-WD29), excluding `exceptId`. */
export async function readProblemHistory(admin: SupabaseClient, orgId: string, r: FollowUpRow, nowMs: number): Promise<FollowUpRow[]> {
  const { data, error } = await admin
    .from("follow_ups")
    .select(FOLLOW_UP_COLUMNS)
    .eq("org_id", orgId)
    .eq("rule_key", r.rule_key)
    .eq("subject_kind", r.subject_kind)
    .eq("subject_samsara_id", r.subject_samsara_id)
    .eq("status", "closed")
    .neq("id", r.id)
    .gte("closed_at", new Date(nowMs - 90 * 86_400_000).toISOString())
    .order("closed_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(`follow_ups history: ${error.message}`);
  return (data ?? []) as unknown as FollowUpRow[];
}

export function sortLines(lines: FollowUpLine[]): FollowUpLine[] {
  return lines.sort(compareFollowUps);
}
