import { z } from "zod";

/**
 * The operations briefing's stored shape and its API (OPERATIONS-ORCHESTRATOR-PLAN D-ORC25, ORC-R1).
 *
 * ── WHERE A SENT BRIEFING LIVES ───────────────────────────────────────────────────────────────────────
 * In the delivery ledger every routed email already writes (`notification_deliveries`, 0598): one row per
 * person per email, with its outcome. The row's one item carries `briefing` — the figures that person was
 * shown and the prose around them — so the Briefings page reads exactly what was sent, to whom, and
 * whether it left, without a second table. Each person sees only their own rows: two readers shown
 * different figures (one without the dollars) each read back what THEY were sent.
 *
 * ⚠ That ledger is pruned at 90 days (DATA-LIFECYCLE, 0598's comment), so the page is the last three
 * months. The durable home for every message is the communication ledger (D-ORC17, lane M's ORC-M1/M3);
 * when the mailer writes there, this page reads there and keeps its history.
 */

const hoursSchema = z.number().nonnegative();
const moneySchema = z.number().nullable();

const count = z.number().int().nonnegative();

export const briefingIdleTrucksViewSchema = z.object({
  minHours: hoursSchema,
  /** Every truck with any idle in the period. */
  trucksIdled: count,
  /** Of those, the ones at or over `minHours` — `rows` is the first of them, capped. */
  trucksOverMin: count,
  rows: z.array(
    z.object({
      unit: z.string(),
      drivers: z.array(z.string()),
      idleHours: hoursSchema,
      /** Null: the Idling page could not judge this truck (too little coverage) — not known, never zero. */
      avoidableHours: hoursSchema.nullable(),
      avoidableUsd: moneySchema,
      idlePct: z.number(),
    }),
  ),
});
export type BriefingIdleTrucksView = z.infer<typeof briefingIdleTrucksViewSchema>;

export const briefingTiresViewSchema = z.object({
  trucks: count,
  trailers: count,
  stillOn: count,
  rows: z.array(
    z.object({
      kind: z.enum(["truck", "trailer"]),
      unit: z.string(),
      truck: z.string().nullable(),
      driver: z.string().nullable(),
      episodes: count,
      hoursOn: hoursSchema.nullable(),
      stillOn: z.boolean(),
    }),
  ),
});
export type BriefingTiresView = z.infer<typeof briefingTiresViewSchema>;

/** One AI worker's week (D-ORC58): every count is the engine's step records, read by `ops/weekReads.ts`. */
export const briefingWorkerWeekSchema = z.object({
  key: z.string(),
  label: z.string(),
  /** Where its switch stands now (D-ORC50); null for a mode the switch has no position for (`confirm`). */
  position: z.enum(["off", "shadow", "on"]).nullable(),
  closedAlone: count,
  closedLegit: count,
  escalated: count,
  reopened: count,
  fallbackTurns: count,
  aiCostUsd: moneySchema,
});
export type BriefingWorkerWeek = z.infer<typeof briefingWorkerWeekSchema>;

export const briefingAutomationsViewSchema = z.object({
  from: z.string(),
  to: z.string(),
  workers: z.array(briefingWorkerWeekSchema),
});
export type BriefingAutomationsView = z.infer<typeof briefingAutomationsViewSchema>;

/**
 * ORC-I2 (D-ORC59 (2)): per worker standing in Shadow, the period's per-stop comparison of what it would have done
 * against what the old rule it replaces actually did — read by the worker's own comparison reader (lane P's, one per
 * playbook, handed in by orchestration/opsRegistry.ts; this side never restates it) — plus its fallback turns and AI
 * cost from the engine's step records (`ops/weekReads.ts`, the same reader as D-ORC58's figures).
 */
export const briefingShadowWorkerSchema = z.object({
  key: z.string(),
  label: z.string(),
  /**
   * Null while the worker has no comparison reader registered: the email says so rather than showing zeros.
   * `wrongFacts` (D-ORC118, lane P's check): would-be texts and calls whose facts did not match the records; null
   * while the reader does not check, so the email says nothing rather than a false zero.
   */
  // `dangerousMisses` (Q14): the worker's one-sided bar where it has one (the road worker's D-RW13); null otherwise.
  comparison: z.object({ agreed: count, workerOnly: count, ruleOnly: count, wrongFacts: count.nullable().default(null), dangerousMisses: count.nullable().default(null) }).nullable(),
  fallbackTurns: count,
  aiCostUsd: moneySchema,
  /**
   * The weekly briefing's line: carrier days in Shadow on production (`readShadowDays`: begun after the release that
   * put the worker in Shadow went live, a turn that day, the switch at Shadow all day), over the four weeks to the
   * period's end, against `OPS_SHADOW_DAYS_NEEDED`. `since` is that release's carrier day; null when no release is
   * named yet (then `counted` is 0 and the line says it is not counted). Null in the daily. `wrongFactOn` (D-ORC118):
   * the latest carrier day since that release with a wrong-fact case; then `counted` is 0 and the line says the count
   * restarted, until the release that fixes it is declared.
   */
  shadowDays: z.object({ counted: count, since: z.string().nullable(), wrongFactOn: z.string().nullable().default(null) }).nullable(),
});
export type BriefingShadowWorker = z.infer<typeof briefingShadowWorkerSchema>;

export const briefingShadowViewSchema = z.object({ from: z.string(), to: z.string(), workers: z.array(briefingShadowWorkerSchema) });
export type BriefingShadowView = z.infer<typeof briefingShadowViewSchema>;

export const briefingViewSchema = z.object({
  idle: z
    .object({
      noData: z.boolean(),
      idleHours: hoursSchema,
      avoidableHours: hoursSchema,
      /** Null: the reader cannot view `accounting`, so no dollars (Q-LM-F1). */
      avoidableUsd: moneySchema,
      trucksJudged: z.number().int().nonnegative(),
      trucksTotal: z.number().int().nonnegative(),
      throughDay: z.string().nullable(),
      previous: z.object({ idleHours: hoursSchema, avoidableHours: hoursSchema, avoidableUsd: moneySchema }).nullable(),
    })
    .nullable(),
  fuelProblems: z
    .object({ open: z.number().int().nonnegative(), recoveredThisQuarter: moneySchema, quarterFrom: z.string() })
    .nullable(),
  followUps: z.object({ total: z.number().int().nonnegative(), byCategory: z.record(z.string(), z.number().int().nonnegative()) }).nullable(),
  connectors: z.object({
    needingAttention: z.number().int().nonnegative(),
    feeds: z.array(
      z.object({ label: z.string(), state: z.string(), ageMinutes: z.number().nullable(), targetMinutes: z.number().nullable(), lead: z.string() }),
    ),
  }),
  /**
   * Q-ORC21: the on-call people an urgent text cannot reach (no confirmed, unstopped number), by name — to a
   * reader who can open Settings › Notifications, where it is fixed. Null otherwise, and on every briefing
   * stored before 2026-12-03.
   */
  onCallWithoutNumber: z.array(z.string()).nullable().default(null),
  /**
   * Which trucks idled and who was in them (briefingDetail.ts) — to a reader who can open the Idling page;
   * `avoidableUsd` null without `accounting`. Null otherwise, and on every briefing stored before 2026-12-04.
   */
  idleTrucks: briefingIdleTrucksViewSchema.nullable().default(null),
  /**
   * Trucks and trailers with a tire warning, and their drivers (briefingDetail.ts) — to a reader who can
   * open the Follow-ups desk, where those warnings are worked. Null otherwise, and before 2026-12-04.
   */
  tires: briefingTiresViewSchema.nullable().default(null),
  /**
   * D-ORC58's measure, per AI worker, over the seven carrier days ending on the period's last day (ORC-R5) — to a
   * reader who can open Settings › Automations, where each worker is switched; `aiCostUsd` null without
   * `accounting`. Null otherwise, and on every briefing stored before 2026-12-05.
   */
  automations: briefingAutomationsViewSchema.nullable().default(null),
  /**
   * ORC-I2's daily Shadow comparison (and, weekly, the Shadow-day count) — to the same readers as `automations`, with
   * `aiCostUsd` null without `accounting`. Null when no worker stands in Shadow, and before 2026-12-05.
   */
  shadow: briefingShadowViewSchema.nullable().default(null),
});
export type BriefingView = z.infer<typeof briefingViewSchema>;

/** What the model must return: up to three short paragraphs, nothing else (D-ORC23). */
export const briefingProseSchema = z.object({
  paragraphs: z.array(z.string().trim().min(1).max(700)).min(1).max(3),
});
export type BriefingProse = z.infer<typeof briefingProseSchema>;

/** How the prose was made — recorded with every briefing in place of an `ai_runs` row (D-AIN10, D-ORC23). */
export const briefingProseSourceSchema = z.object({
  source: z.enum(["model", "template"]),
  promptVersion: z.string(),
  model: z.string().nullable(),
  /** sha256 of the facts the model was given; the same facts always hash the same. */
  inputHash: z.string().nullable(),
  requestId: z.string().nullable(),
  inputTokens: z.number().int().nonnegative().nullable(),
  outputTokens: z.number().int().nonnegative().nullable(),
  /** Why the plain text was sent instead: `no_key`, `refused`, `off_schema`, `no_tool_use`, `quoted_a_number_not_in_the_facts`, `error`. */
  fallbackReason: z.string().nullable(),
});
export type BriefingProseSource = z.infer<typeof briefingProseSourceSchema>;

export const briefingRecordSchema = z.object({
  version: z.literal(1),
  kind: z.enum(["daily", "weekly"]),
  period: z.object({ from: z.string(), to: z.string(), label: z.string() }),
  view: briefingViewSchema,
  facts: z.array(z.string()),
  paragraphs: z.array(z.string()),
  prose: briefingProseSourceSchema,
  generatedAt: z.string(),
});
export type BriefingRecord = z.infer<typeof briefingRecordSchema>;

export const briefingStatusSchema = z.enum(["queued", "sent", "failed", "skipped"]);

/** `GET /api/briefings` — the caller's own briefings, newest first. */
export const briefingListItemSchema = z.object({
  id: z.string(),
  kind: z.enum(["daily", "weekly"]),
  title: z.string(),
  periodLabel: z.string(),
  status: briefingStatusSchema,
  sentAt: z.string().nullable(),
  createdAt: z.string(),
});
export type BriefingListItem = z.infer<typeof briefingListItemSchema>;
export const briefingListSchema = z.object({ briefings: z.array(briefingListItemSchema) });
export type BriefingList = z.infer<typeof briefingListSchema>;

/** `GET /api/briefings/:id` — one of the caller's own, as it was sent. */
export const briefingDetailSchema = z.object({
  id: z.string(),
  status: briefingStatusSchema,
  sentAt: z.string().nullable(),
  createdAt: z.string(),
  record: briefingRecordSchema,
});
export type BriefingDetail = z.infer<typeof briefingDetailSchema>;

/**
 * Whether each operations briefing is sent at all (`briefing_settings`, 0727) — Settings › Notifications'
 * switch on each briefing's card. No row = OFF: owner ruling 2026-12-06, "stop sending these emails by
 * default". Who receives a briefing that is on is still only its alert route (briefingAlerts.ts); the
 * switch answers "is it sent", the route "to whom", and neither restates the other.
 */
export const briefingSendingSaveSchema = z.object({ kind: z.enum(["daily", "weekly"]), on: z.boolean() });
export type BriefingSendingSave = z.infer<typeof briefingSendingSaveSchema>;

const briefingSendingOneSchema = z.object({ on: z.boolean(), updatedAt: z.string().nullable(), updatedByName: z.string().nullable() });
/** `GET /api/briefings/sending` — each briefing's switch and who last moved it. */
export const briefingSendingSchema = z.object({ daily: briefingSendingOneSchema, weekly: briefingSendingOneSchema });
export type BriefingSending = z.infer<typeof briefingSendingSchema>;
