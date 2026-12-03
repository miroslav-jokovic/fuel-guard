import { z } from "zod";
import { FOLLOW_UP_CATEGORIES } from "./followUpRules.js";
import { CASE_COLOURS } from "./followUpCaseColour.js";
import { opsModeSchema } from "./ops/modes.js";
import { SAMSARA_FEED_IDS, type SamsaraFeedState } from "./samsara/feedHealth.js";

/**
 * The Operations page (OPERATIONS-ORCHESTRATOR-PLAN D-ORC28, D-ORC26, D-ORC27; ORC-R2): `GET /api/operations/overview`.
 *
 * One screen that says how far each automatic check may go and what it did today, how the cases it and the
 * rules opened stand, and whether the data the checks decide on is fresh. Read-only: the desk stays the only
 * place a case is worked (D-ORC28), and `/settings/operations` the only place a check is changed.
 *
 * ── EVERY FIGURE IS SOMEBODY ELSE'S READER ───────────────────────────────────────────────────────────────
 *  · A check's mode, pilot, holdout, today's counts and its harm breaker — lane K's `readPlaybookOverview`
 *    (modules/ops), the same tables and the same carrier day the runner's own limits count (D-ORC11).
 *  · Open cases by colour — lane C's `countOpenByColour` (modules/followups), the desk's own `caseColour` on
 *    the desk's own rows (D-ORC9), so the page and the desk cannot disagree about a case.
 *  · Data feeds — the feed pulse (`samsaraFeedPulse`, exactly `/samsara/feed-pulse` and the briefing's figure)
 *    for the words, and the engine's breaker (`opsBreaker` over the runner's own `sourceFreshness` mapping,
 *    D-ORC36) for whether the checks reading it are paused. Never a second heartbeat (D-ORC27).
 */

/** The feed pulse's states, held to `SamsaraFeedState` both ways so a new state is a compile error here. */
const FEED_STATES = ["fresh", "late", "failing", "never", "disabled"] as const satisfies readonly SamsaraFeedState[];
const feedStatesComplete: SamsaraFeedState extends (typeof FEED_STATES)[number] ? true : false = true;
void feedStatesComplete;

const count = z.number().int().nonnegative();

export const operationsPlaybookSchema = z.object({
  key: z.string(),
  version: z.number().int().positive(),
  /** The check's name in words, from its declaration. */
  label: z.string(),
  caseCategory: z.enum(FOLLOW_UP_CATEGORIES),
  /** Its row under the org cap (`orgPlaybookMode`); `watch` when nobody ever saved one (D-ORC11). */
  mode: opsModeSchema,
  /** Trucks on the pilot list; `all` is the owner's explicit fleet-wide act (D-ORC34). */
  pilot: z.object({ vehicles: count, all: z.boolean() }),
  holdout: z.object({ vehicles: count }),
  /** Since the start of the carrier's day (`day` below). */
  today: z.object({
    /** Runs started today. */
    runs: count,
    /** Act decisions recorded as "would act" (Watch, or a hold above it would have been an act). */
    wouldAct: count,
    /** Actions it carried out. */
    acted: count,
    /** Runs that ended held today. */
    held: count,
  }),
  /** Runs waiting now for a person to confirm their prepared action, on the desk (D-ORC13). */
  awaitingConfirm: count,
  /**
   * The harm breaker (D-ORC33): `lowered` while the check's newest mode change is the breaker's own — it put the
   * check back to Watch and nobody has promoted it since. `lastTrippedAt` is the newest trip, ever.
   */
  harmBreaker: z.object({ lowered: z.boolean(), lastTrippedAt: z.string().nullable() }),
  /** The data feeds its facts read (D-ORC36), each a `connectors[].source`. */
  sources: z.array(z.string()),
});
export type OperationsPlaybook = z.infer<typeof operationsPlaybookSchema>;

export const operationsConnectorSchema = z.object({
  /** The engine's name for the source (`OpsFactSource`, e.g. `samsara_positions`). */
  source: z.string(),
  feed: z.enum(SAMSARA_FEED_IDS),
  label: z.string(),
  state: z.enum(FEED_STATES),
  ageMinutes: z.number().nullable(),
  targetMinutes: z.number().nullable(),
  lastSuccessAt: z.string().nullable(),
  /** One sentence from the feed pulse; it never quotes the vendor. */
  lead: z.string(),
  /** The engine's breaker for this source (D-ORC36): open = every run reading it holds `connector_stale`. */
  breakerOpen: z.boolean(),
  /** The checks that read it, by key. */
  readBy: z.array(z.string()),
});
export type OperationsConnector = z.infer<typeof operationsConnectorSchema>;

export const operationsCaseCountsSchema = z.object({
  category: z.enum(FOLLOW_UP_CATEGORIES),
  colours: z.record(z.enum(CASE_COLOURS), count),
});
export type OperationsCaseCounts = z.infer<typeof operationsCaseCountsSchema>;

export const operationsOverviewSchema = z.object({
  /** The carrier's calendar day the `today` counts cover (YYYY-MM-DD, in its own zone). */
  day: z.string(),
  /** The platform's kill switch over every org (0700); read-only here. */
  global: z.object({ disabled: z.boolean(), reason: z.string().nullable() }),
  /** The org's cap over every check (row `*`); null when none is set. */
  orgCap: opsModeSchema.nullable(),
  playbooks: z.array(operationsPlaybookSchema),
  /** Open cases per category and colour, every category in the contract's order. */
  cases: z.array(operationsCaseCountsSchema),
  /** The feeds the loaded checks read, worst first, as the feed pulse orders them. */
  connectors: z.array(operationsConnectorSchema),
});
export type OperationsOverview = z.infer<typeof operationsOverviewSchema>;

/** The screen (Q-ORC7: admin, fleet and safety managers from the start; the carrier may change it). */
export const OPERATIONS_SURFACE = "ops.overview";
