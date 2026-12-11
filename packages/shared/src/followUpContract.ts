import { z } from "zod";
import { recordId } from "./recordId.js";
import {
  FOLLOW_UP_CATEGORIES,
  FOLLOW_UP_SEVERITIES,
  FOLLOW_UP_SEVERITY_RANK,
  FOLLOW_UP_SOURCE_KINDS,
  FOLLOW_UP_SUBJECTS,
  WARNING_SOURCES,
  WARNING_SUBJECTS,
  type FollowUpCategory,
  type FollowUpSeverity,
} from "./followUpRules.js";
import { CASE_COLOUR_REASONS, CASE_COLOURS } from "./followUpCaseColour.js";
import { followUpCallScriptSchema, followUpCommunicationSchema } from "./followUpCaseDetail.js";
import { followUpCaseBillSchema } from "./repairBillCaseContract.js";
import { opsRunTimelineSchema } from "./ops/runTimeline.js";
import { FOLLOW_UP_DESK_SECTIONS } from "./followUpDesks.js";
import { truckFaultCodeSchema, truckLampStateSchema } from "./truckFaultCodes.js";

/**
 * The warning desk's wire (docs/plans/maintenance/WARNING-DESK-PLAN.md WD4/WD5): what
 * `/api/follow-ups` sends the Follow-ups page, the Route follow-ups page and the "Follow-up rules"
 * settings card, and what they send back. The rule catalogue and the derived states (`looksFixed`,
 * `warnedAfterContact`) are `followUpRules.ts`'s; this file only carries them.
 */

export const FOLLOW_UP_STATUSES = ["new", "called", "sent_to_shop", "closed"] as const;
export type FollowUpStatus = (typeof FOLLOW_UP_STATUSES)[number];

export const FOLLOW_UP_OUTCOMES = ["fixed", "not_a_problem"] as const;
export type FollowUpOutcome = (typeof FOLLOW_UP_OUTCOMES)[number];

/**
 * Mirrors `follow_up_actions.action`'s CHECK (0653, widened by 0665). `act_on_follow_ups` is the authority;
 * `snoozed` / `unsnoozed` exist only through it (WARNING-DESK-V2-PLAN D-WD25).
 */
export const FOLLOW_UP_ACTIONS = [
  "called", "no_answer", "sent_to_shop", "note", "assigned", "closed_fixed", "closed_not_a_problem", "snoozed", "unsnoozed",
] as const;
export type FollowUpAction = (typeof FOLLOW_UP_ACTIONS)[number];

/**
 * What only a PLAYBOOK records, through `act_on_follow_up_as_policy` (0695, D-ORC8/D-ORC22) — never a person's
 * act, so they are not in `FOLLOW_UP_ACTIONS` (the act request's list). A playbook's close is `closed_fixed`.
 * `follow_up_actions.action`'s CHECK is exactly the two lists together (pinned by the warning-desk matrix).
 */
export const FOLLOW_UP_POLICY_ACTIONS = ["escalated", "reopened"] as const;
export type FollowUpPolicyAction = (typeof FOLLOW_UP_POLICY_ACTIONS)[number];
export const FOLLOW_UP_RECORDED_ACTIONS = [...FOLLOW_UP_ACTIONS, ...FOLLOW_UP_POLICY_ACTIONS] as const;
export type FollowUpRecordedAction = (typeof FOLLOW_UP_RECORDED_ACTIONS)[number];

/**
 * How the record names a playbook that acted (`policy:low_fuel` → "Automatic check · low fuel"): the office
 * reads who did it, and a playbook is no person (AI-NATIVE §10). Its key is shown, never dressed as a name.
 */
export function policyActorName(policy: string): string {
  return `Automatic check · ${policy.replace(/^policy:/, "").replace(/_/g, " ")}`;
}

/** Actions that need a note (WD015): a note is its text; "not a problem" must say why (D-WD6). */
export const FOLLOW_UP_NOTE_REQUIRED: readonly FollowUpAction[] = ["note", "closed_not_a_problem"];

export const FOLLOW_UP_STATUS_LABELS: Record<FollowUpStatus, string> = {
  new: "New",
  called: "Driver called",
  sent_to_shop: "Sent to shop",
  closed: "Closed",
};

/** How the history reads each action — past tense; the row says who (a person, or a playbook by name). */
export const FOLLOW_UP_ACTION_LABELS: Record<FollowUpRecordedAction, string> = {
  called: "Called the driver",
  no_answer: "Called — no answer",
  sent_to_shop: "Sent to the shop",
  note: "Note",
  assigned: "Took it",
  closed_fixed: "Closed — fixed",
  closed_not_a_problem: "Closed — not a problem",
  snoozed: "Snoozed",
  unsnoozed: "Back on the desk",
  escalated: "Escalated",
  reopened: "Opened again — it came back",
};

/**
 * What was done, recorded on every close (D-WD24) — mirrors 0665's outcome-code CHECK. The
 * family IS the outcome: `act_on_follow_ups` refuses a code from the other family (WD016), so `outcome`
 * (fixed / not a problem) and every reader of it stay true.
 */
export const FOLLOW_UP_OUTCOME_CODES = {
  fixed: ["coached", "verbal_warning", "training_assigned", "repaired_on_road", "repaired_in_shop", "part_replaced"],
  not_a_problem: ["false_alert", "data_error", "driver_disputes", "already_handled"],
} as const satisfies Record<FollowUpOutcome, readonly string[]>;
export type FollowUpOutcomeCode = (typeof FOLLOW_UP_OUTCOME_CODES)[FollowUpOutcome][number];
export const FOLLOW_UP_OUTCOME_CODE_LIST = [...FOLLOW_UP_OUTCOME_CODES.fixed, ...FOLLOW_UP_OUTCOME_CODES.not_a_problem] as const;

export const FOLLOW_UP_OUTCOME_CODE_LABELS: Record<FollowUpOutcomeCode, string> = {
  coached: "Coached on the call",
  verbal_warning: "Verbal warning",
  training_assigned: "Training assigned",
  repaired_on_road: "Repaired on the road",
  repaired_in_shop: "Repaired in the shop",
  part_replaced: "Part replaced",
  false_alert: "False alert",
  data_error: "Data error",
  driver_disputes: "Driver disputes it",
  already_handled: "Already handled",
};

/** Why a line is set aside, and for how long at most (D-WD25) — mirrors 0665's snooze-reason CHECK. */
export const FOLLOW_UP_SNOOZE_REASONS = ["unit_in_shop", "home_time", "waiting_parts", "other"] as const;
export type FollowUpSnoozeReason = (typeof FOLLOW_UP_SNOOZE_REASONS)[number];
export const FOLLOW_UP_SNOOZE_REASON_LABELS: Record<FollowUpSnoozeReason, string> = {
  unit_in_shop: "Unit in the shop",
  home_time: "Driver on home time",
  waiting_parts: "Waiting on parts",
  other: "Other (say why)",
};
export const FOLLOW_UP_SNOOZE_MAX_DAYS = 30;
/** One call to `act_on_follow_ups` at most this many lines — the bulk bar's ceiling (D-WD30). */
export const FOLLOW_UP_BATCH_MAX = 200;

export const FOLLOW_UP_CATEGORY_LABELS: Record<FollowUpCategory, string> = {
  maintenance: "Maintenance",
  safety: "Safety",
  compliance: "Compliance",
  route: "Route",
  idling: "Idling",
};

/**
 * Who the line says to call, and which record said so (D-WD15) — so a guess is never shown as a fact.
 * `samsara`: the driver Samsara named on the warning, or the driver Samsara has on the truck now.
 * `trailer_pairing`: the trailer's current truck (Samsara's pairing), then that truck's driver.
 */
export const FOLLOW_UP_DRIVER_SOURCES = ["samsara", "trailer_pairing"] as const;
export type FollowUpDriverSource = (typeof FOLLOW_UP_DRIVER_SOURCES)[number];
export const FOLLOW_UP_DRIVER_SOURCE_LABELS: Record<FollowUpDriverSource, string> = {
  samsara: "from Samsara",
  trailer_pairing: "trailer pairing",
};

const unitRef = z.object({ id: recordId().nullable(), number: z.string() });

export const followUpLineSchema = z.object({
  id: recordId(),
  ruleKey: z.string(),
  ruleLabel: z.string(),
  /** The rule's window, for "5 times in 3 days". */
  windowDays: z.number().int().positive(),
  category: z.enum(FOLLOW_UP_CATEGORIES),
  severity: z.enum(FOLLOW_UP_SEVERITIES),
  status: z.enum(FOLLOW_UP_STATUSES),
  outcome: z.enum(FOLLOW_UP_OUTCOMES).nullable(),
  subjectKind: z.enum(FOLLOW_UP_SUBJECTS),
  /** Samsara's name for the unit or driver — shown when the roster does not know it. */
  subjectName: z.string().nullable(),
  /** False when Samsara names a unit or driver the roster has no row for ("not in roster"). */
  inRoster: z.boolean(),
  truck: unitRef.nullable(),
  trailer: unitRef.nullable(),
  driver: z
    .object({
      id: recordId().nullable(),
      name: z.string(),
      phone: z.string().nullable(),
      source: z.enum(FOLLOW_UP_DRIVER_SOURCES),
    })
    .nullable(),
  warningCount: z.number().int().nonnegative(),
  firstAt: z.string(),
  lastAt: z.string(),
  contactedAt: z.string().nullable(),
  closedAt: z.string().nullable(),
  mine: z.boolean(),
  /** Derived when the line is drawn (D-WD6), never stored. */
  looksFixed: z.boolean(),
  warnedAgain: z.boolean(),
  version: z.number().int().positive(),
  // ── the workflow (WARNING-DESK-V2-PLAN D-WD22–D-WD26, migration 0665) ──
  /** Who owns the line — the first person to act, or whoever it was given to (D-WD22). */
  assignee: z.object({ id: recordId(), name: z.string() }).nullable(),
  /** "Call back at", set by No answer (D-WD23); `callBackDue` once it has passed. */
  dueAt: z.string().nullable(),
  callBackDue: z.boolean(),
  /** Two No answers since the last call that got through, inside a day — derived from the record (D-WD23). */
  cantReach: z.boolean(),
  /** Set aside until then, for this reason (D-WD25). `snoozed` is whether it is aside NOW (`isSnoozed`). */
  snoozedUntil: z.string().nullable(),
  snoozeReason: z.enum(FOLLOW_UP_SNOOZE_REASONS).nullable(),
  snoozed: z.boolean(),
  /** What was done, on a line closed since 0665 (D-WD24). */
  outcomeCode: z.enum(FOLLOW_UP_OUTCOME_CODE_LIST).nullable(),
  /**
   * The person a call reaches, for the By driver view (D-WD26): `driver:<roster id>`, else
   * `samsara:<Samsara driver id>`, else null when nobody is on the unit. Two lines with one key are one call.
   */
  personKey: z.string().nullable(),
  // ── the case (OPERATIONS-ORCHESTRATOR-PLAN D-ORC7–D-ORC9, migration 0695) ──
  /** `caseColour()` with its reason — derived when the line is drawn, never stored (D-ORC9). */
  colour: z.enum(CASE_COLOURS),
  colourReason: z.enum(CASE_COLOUR_REASONS),
  /** The signal row a playbook opened the case from; null on a rule line (its source is its warnings). */
  source: z.object({ kind: z.enum(FOLLOW_UP_SOURCE_KINDS), id: z.string() }).nullable(),
  /** The playbook run working the case. */
  runId: recordId().nullable(),
  /** The escalation ladder's rung, 0 = never escalated (D-ORC22). */
  escalationLevel: z.number().int().min(0),
  escalatedAt: z.string().nullable(),
  /** `policy:<playbook>` when a playbook closed it; null when a person did or it is open (D-ORC8). */
  closedByPolicy: z.string().nullable(),
});
export type FollowUpLine = z.infer<typeof followUpLineSchema>;

export const followUpListSchema = z.object({
  lines: z.array(followUpLineSchema),
  /** The desk asked for, and its categories this caller may see (followUpDesks.ts, D-ORC41). */
  desk: z.enum(FOLLOW_UP_DESK_SECTIONS),
  categories: z.array(z.enum(FOLLOW_UP_CATEGORIES)),
  /** Open urgent cases of the other desks, for a caller on call here (D-ORC41, Q-ORC12); null when not on call. */
  onCall: z.number().int().nonnegative().nullable(),
  /** Open lines per category, for the tab badges. */
  counts: z.record(z.enum(FOLLOW_UP_CATEGORIES), z.number().int().nonnegative()),
  /** The Closed filter shows at most this many, newest close first. */
  closedLimit: z.number().int().positive(),
});
export type FollowUpList = z.infer<typeof followUpListSchema>;

export const followUpWarningSchema = z.object({
  id: recordId(),
  source: z.enum(WARNING_SOURCES),
  label: z.string(),
  happenedAt: z.string(),
  endedAt: z.string().nullable(),
  stillActive: z.boolean(),
  unitName: z.string().nullable(),
  driverName: z.string().nullable(),
  samsaraUrl: z.string().nullable(),
  /** A safety event with video: the id the video endpoint takes. */
  videoEventId: z.string().nullable(),
  /** Samsara's coaching state for a safety event, read back as Samsara holds it (D-WD8). */
  coachingState: z.string().nullable(),
  /** An Out of route alert on a truck: the drawer can draw it on our map (OUT-OF-ROUTE-MAP-ANALYSIS D-ORM1). */
  routeMap: z.boolean(),
});
export type FollowUpWarning = z.infer<typeof followUpWarningSchema>;

export const followUpActionRowSchema = z.object({
  id: recordId(),
  action: z.enum(FOLLOW_UP_RECORDED_ACTIONS),
  note: z.string().nullable(),
  /** The person's name, or the playbook's for a policy row (`policy` set). */
  actorName: z.string(),
  /** `policy:<playbook>` when a playbook acted (0695); null when a person did. */
  policy: z.string().nullable(),
  at: z.string(),
  /** What the act set (0665): who it was given to, when to call back, what was done, the snooze. */
  assigneeName: z.string().nullable(),
  dueAt: z.string().nullable(),
  outcomeCode: z.enum(FOLLOW_UP_OUTCOME_CODE_LIST).nullable(),
  snoozedUntil: z.string().nullable(),
  snoozeReason: z.enum(FOLLOW_UP_SNOOZE_REASONS).nullable(),
});
export type FollowUpActionRow = z.infer<typeof followUpActionRowSchema>;

export const followUpDetailSchema = z.object({
  line: followUpLineSchema,
  /** The top of the drawer (D-WD28); null when the rule is gone (its Samsara configuration deleted). */
  script: followUpCallScriptSchema.nullable(),
  /** The caller works this line's category (manage on the section behind its screen); else read-only. */
  canAct: z.boolean(),
  warnings: z.array(followUpWarningSchema),
  actions: z.array(followUpActionRowSchema),
  /**
   * The same problem on the same unit or driver, closed in the last 90 days, newest first (D-WD29): "the
   * 3rd tire line on this trailer since 09-01, last: part replaced" — what tells a person it is no one-off.
   */
  history: z.array(
    z.object({
      id: recordId(),
      closedAt: z.string(),
      outcome: z.enum(FOLLOW_UP_OUTCOMES),
      outcomeCode: z.enum(FOLLOW_UP_OUTCOME_CODE_LIST).nullable(),
      warningCount: z.number().int().nonnegative(),
    }),
  ),
  /** ORC-C3 (D-ORC17): the messages about the case or to its driver and unit since it began, newest first. */
  communications: z.array(followUpCommunicationSchema).default([]),
  /** 0770 (lane B audit B#3): on a `play:repair_bills` case, every bill handed to it, one line each; else empty. */
  bills: z.array(followUpCaseBillSchema).default([]),
  /** ORC-C3: the history of the playbook run working the case (`readRunTimeline`, ORC-K4a); null for a rule line. */
  run: opsRunTimelineSchema.nullable().default(null),
  /** ORC-C4: the run's playbook's words for its own hold reasons (`playbookHoldLabel`, ORC-K4b), by key. */
  holdLabels: z.record(z.string(), z.string()).default({}),
});
export type FollowUpDetail = z.infer<typeof followUpDetailSchema>;

/** What one act may carry besides its action (0665's `act_on_follow_ups` item, camel-cased). */
const actFields = {
  action: z.enum(FOLLOW_UP_ACTIONS),
  note: z.string().max(2000).nullish(),
  /** `assigned`: the person it is given to — "Take it" is the caller's own id (D-WD22). */
  assigneeId: recordId().nullish(),
  /** `no_answer`: when to call back (D-WD23). */
  dueAt: z.iso.datetime({ offset: true }).nullish(),
  /** A close: what was done, of the close's own family (D-WD24). */
  outcomeCode: z.enum(FOLLOW_UP_OUTCOME_CODE_LIST).nullish(),
  /** `snoozed`: until when, and why (D-WD25). */
  snoozedUntil: z.iso.datetime({ offset: true }).nullish(),
  snoozeReason: z.enum(FOLLOW_UP_SNOOZE_REASONS).nullish(),
};

type ActFields = { action: FollowUpAction; note?: string | null; assigneeId?: string | null; snoozedUntil?: string | null; snoozeReason?: FollowUpSnoozeReason | null; outcomeCode?: FollowUpOutcomeCode | null };

/**
 * The refusals the page can name beside a field before the database is asked — the same rules
 * `act_on_follow_ups` enforces (WD015–WD017), so a person learns what is missing without a round trip.
 */
function actProblems(b: ActFields): { path: string; message: string }[] {
  const out: { path: string; message: string }[] = [];
  const note = (b.note ?? "").trim();
  if (FOLLOW_UP_NOTE_REQUIRED.includes(b.action) && !note) out.push({ path: "note", message: "This needs a note." });
  if (b.action === "assigned" && !b.assigneeId) out.push({ path: "assigneeId", message: "Choose who takes it." });
  if (b.action === "snoozed") {
    if (!b.snoozedUntil) out.push({ path: "snoozedUntil", message: "Choose until when." });
    if (!b.snoozeReason) out.push({ path: "snoozeReason", message: "Choose why." });
    else if (b.snoozeReason === "other" && !note) out.push({ path: "note", message: "Say why it is set aside." });
  }
  // Every close says what was done (D-WD24). Required since C2 (2026-11-29), when the page began asking;
  // until then a close without one went through 0653's function (`legacyClose`, removed with this rule).
  if ((b.action === "closed_fixed" || b.action === "closed_not_a_problem") && !b.outcomeCode) {
    out.push({ path: "outcomeCode", message: "Choose what was done." });
  }
  if (b.outcomeCode) {
    const family = b.action === "closed_fixed" ? "fixed" : b.action === "closed_not_a_problem" ? "not_a_problem" : null;
    if (!family || !(FOLLOW_UP_OUTCOME_CODES[family] as readonly string[]).includes(b.outcomeCode)) {
      out.push({ path: "outcomeCode", message: "That is not what this close records." });
    }
  }
  return out;
}

function refineAct(b: ActFields, ctx: z.RefinementCtx): void {
  for (const p of actProblems(b)) ctx.addIssue({ code: "custom", message: p.message, path: [p.path] });
}

export const followUpActionRequestSchema = z
  .object({ ...actFields, version: z.number().int().positive() })
  .superRefine(refineAct);
export type FollowUpActionRequest = z.infer<typeof followUpActionRequestSchema>;

/**
 * One act on several lines at once (D-WD26 one call for a driver's lines, D-WD30 the bulk bar): the same
 * action and values on every line, each at the version the person saw — all saved or none.
 */
export const followUpBulkActionRequestSchema = z
  .object({
    ...actFields,
    items: z
      .array(z.object({ id: recordId(), version: z.number().int().positive() }))
      .min(1)
      .max(FOLLOW_UP_BATCH_MAX)
      .refine((items) => new Set(items.map((i) => i.id)).size === items.length, { message: "A follow-up is listed twice." }),
  })
  .superRefine(refineAct);
export type FollowUpBulkActionRequest = z.infer<typeof followUpBulkActionRequestSchema>;

/** The people a line can be given to: who holds its screen today (D-WD22) — the Permissions page's answer. */
export const followUpAssigneesSchema = z.object({ people: z.array(z.object({ id: recordId(), name: z.string() })) });
export type FollowUpAssignees = z.infer<typeof followUpAssigneesSchema>;

// ── derived states of the workflow (D-WD23, D-WD25) — pure, computed when the line is drawn ────────
/**
 * Is the line set aside NOW? Until its date — unless an URGENT warning arrived after it was set aside,
 * which ends the snooze without anybody writing it (so the collector never writes a person's columns).
 */
export function isSnoozed(
  l: { snoozedUntil: string | null; snoozedAt: string | null; severity: FollowUpSeverity; lastAt: string; status: FollowUpStatus },
  nowMs: number,
): boolean {
  if (l.status === "closed" || !l.snoozedUntil || Date.parse(l.snoozedUntil) <= nowMs) return false;
  return !(l.severity === "urgent" && l.snoozedAt !== null && Date.parse(l.lastAt) > Date.parse(l.snoozedAt));
}

/**
 * "Can't reach the driver": two No answers since the last call that got through (or the line began), the
 * first inside the last day. Read from the record, never stored. `acts` is any order.
 */
export function cantReachDriver(acts: readonly { action: string; at: string }[], nowMs: number): boolean {
  const sorted = [...acts].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  let misses: number[] = [];
  for (const a of sorted) {
    if (a.action === "called" || a.action === "sent_to_shop") misses = [];
    else if (a.action === "no_answer") misses.push(Date.parse(a.at));
  }
  return misses.length >= 2 && nowMs - (misses[misses.length - 2] ?? 0) <= 24 * 3_600_000;
}

/**
 * A safety event's video (D-WD7): a fresh signed link, fetched on the click and never stored (≈ 8 h
 * life), or — for a crash, whose video Samsara's Sensitive Assets setting blurs for API tokens — the
 * link to open it in Samsara instead.
 */
export const followUpVideoSchema = z.discriminatedUnion("restricted", [
  z.object({ restricted: z.literal(false), urls: z.array(z.object({ url: z.string(), input: z.string().nullable() })) }),
  z.object({ restricted: z.literal(true), samsaraUrl: z.string().nullable() }),
]);
export type FollowUpVideo = z.infer<typeof followUpVideoSchema>;

/**
 * Samsara's fault codes on a maintenance follow-up's truck (OUT-OF-ROUTE-MAP-ANALYSIS §7, D-ORM8–10),
 * read when the drawer opens and never stored. `samsara`: the truck's latest reading (`asOf` is when
 * Samsara took it — measured from minutes to 561 days old, so it is always shown) and the codes that
 * came and went since `since`. `stored`: Samsara did not answer, and these are the codes the collector
 * kept when the truck's lamp last came on (`asOf`) — fewer, older, and said so.
 */
export const followUpTruckCodesSchema = z.discriminatedUnion("source", [
  z.object({
    source: z.literal("samsara"),
    asOf: z.string().nullable(),
    lamps: truckLampStateSchema.nullable(),
    now: z.array(truckFaultCodeSchema),
    cameAndWent: z.array(truckFaultCodeSchema.extend({ firstSeen: z.string(), lastSeen: z.string() })),
    since: z.string(),
    sinceCapped: z.boolean(),
  }),
  z.object({
    source: z.literal("stored"),
    asOf: z.string(),
    now: z.array(truckFaultCodeSchema),
  }),
]);
export type FollowUpTruckCodes = z.infer<typeof followUpTruckCodesSchema>;

// ── rules (admin only, D-WD10) ──────────────────────────────────────────────────────────────────
const ruleSettings = {
  enabled: z.boolean(),
  thresholdCount: z.number().int().min(1).max(50),
  windowDays: z.number().int().min(1).max(30),
  minActiveHours: z.number().int().min(0).max(720),
  category: z.enum(FOLLOW_UP_CATEGORIES),
  severity: z.enum(FOLLOW_UP_SEVERITIES),
};
export const followUpRuleSaveSchema = z.object(ruleSettings);
export type FollowUpRuleSave = z.infer<typeof followUpRuleSaveSchema>;

export const followUpRuleViewSchema = z.object({
  key: z.string(),
  label: z.string(),
  source: z.enum(WARNING_SOURCES),
  subject: z.enum(WARNING_SUBJECTS),
  ...ruleSettings,
  /** True when an admin's override is stored; "Reset to default" removes it. */
  overridden: z.boolean(),
  defaults: z.object(ruleSettings),
  /** The Samsara alert configuration this rule counts, for `alert:<id>` rules. */
  samsara: z.object({ id: z.string(), name: z.string(), isEnabled: z.boolean() }).nullable(),
  /** Read-only: the catalogue's words, approved by the safety manager (Q-WD14) — no admin edits them. */
  script: followUpCallScriptSchema,
});
export type FollowUpRuleView = z.infer<typeof followUpRuleViewSchema>;

export const followUpRulesSchema = z.object({
  rules: z.array(followUpRuleViewSchema),
  /** Samsara could not be asked for its alert configurations (no token, or it failed): only the fixed kinds are listed. */
  samsaraUnavailable: z.boolean(),
});
export type FollowUpRules = z.infer<typeof followUpRulesSchema>;

// ── the list's order (D-WD18, superseding D-WD12's sort) ────────────────────────────────────────
/**
 * Newest activity first: the line whose LAST warning is the most recent leads, as every list of records
 * in the app does (design contract §5.3, D-DLC4). Closed lines: newest close first. Equal times fall back
 * to severity, so two lines warned in the same second still put the urgent one on top. Pure.
 *
 * Until 2026-11-27 the desk sorted urgent → high → normal, then "warned again", then OLDEST first (D-WD12).
 * On release day the owner saw new safety events in Samsara while the top of the desk read "4 h ago" — a
 * red-light line from 3:31 PM above the 6:23 PM following-distance warnings — and read it as the feed being
 * four hours behind; it was 5–11 minutes behind. Owner ruling the same evening: "display activities from
 * newest to oldest". Severity stays on the line as its badge, and the Severity filter finds the urgent ones.
 */
export function compareFollowUps(
  a: Pick<FollowUpLine, "severity" | "lastAt" | "status" | "closedAt">,
  b: Pick<FollowUpLine, "severity" | "lastAt" | "status" | "closedAt">,
): number {
  if (a.status === "closed" && b.status === "closed") return Date.parse(b.closedAt ?? "") - Date.parse(a.closedAt ?? "");
  const newest = Date.parse(b.lastAt) - Date.parse(a.lastAt);
  if (newest !== 0) return newest;
  return FOLLOW_UP_SEVERITY_RANK[a.severity] - FOLLOW_UP_SEVERITY_RANK[b.severity];
}

/** "5 times in 3 days" — the days the warnings actually span, never more than the rule's window. */
export function followUpTimesLabel(count: number, firstAt: string, lastAt: string): string {
  const days = Math.max(1, Math.ceil((Date.parse(lastAt) - Date.parse(firstAt)) / 86_400_000));
  const times = count === 1 ? "once" : `${count} times`;
  return count === 1 ? times : `${times} in ${days} ${days === 1 ? "day" : "days"}`;
}
