import { z } from "zod";
import { OPS_STEP_KINDS, OPS_STEP_OUTCOMES } from "./actionState.js";
import { OPS_MODES } from "./modes.js";
import { OPS_RUN_OUTCOMES, OPS_RUN_STATES } from "./runState.js";

/**
 * One run's history as the Follow-ups desk shows it (OPERATIONS-ORCHESTRATOR-PLAN ORC-C3 "desk shows … run
 * timeline"; read by `readRunTimeline`, ORC-K4a). The wire contract lives here, not in the api, so the desk
 * (lane C) and the Operations page (lane R) parse one shape (D-ARC2).
 *
 * ── WHY A SUBSET OF `detail` ────────────────────────────────────────────────────────────────────
 * `ops_playbook_steps.detail` is the runner's notebook: it carries the playbook key, the capability, the
 * driver id it counted a limit against, the fact that went stale, the re-check time. It is free-form jsonb,
 * so a later runner or playbook may add anything to it — a fact value, a phone number, a draft's text. The
 * desk shows only the keys named below; a new key reaches a screen when it is added HERE, on purpose, never
 * because a writer started putting it in the row. `facts_hash` and `ai` are not shown at all: the hash is
 * audit evidence (AI-NATIVE §10), and the AI record is cost and prompt data, not history.
 */

/** The `detail` keys a screen may show, each a string the runner writes (runner.ts). */
export const OPS_TIMELINE_DETAIL_KEYS = [
  /** act: the capability the step was about (`messaging.message_driver`). */
  "capability",
  /** act `skipped`: why (`kill_switch`). */
  "why",
  /** verify held on a re-check hold (ORC-K3b): when the gate is asked again. */
  "recheckAt",
  /** wait: when the playbook's recheck is due. */
  "dueAt",
  /** verify held `stale_fact` / `missing_fact`: which fact (D-ORC6). */
  "fact",
  /** resolve: `fixed` or `not_a_problem`. */
  "outcome",
  /**
   * ORC-W2 (desk C5): escalate `worker_escalated` — the worker's own words for why a person must take it (≤ 400);
   * fallback — which `OpsTurnFailure` sent the run to the code rule.
   */
  "reason",
  /** ORC-W2 (desk C5): decide — the worker's one-line account of its turn (≤ 400). */
  "summary",
  /** ORC-W2: a `wake_<event>` recheck — the ledger event that woke the run before its recheck (`replied`). */
  "woke",
] as const;
export type OpsTimelineDetailKey = (typeof OPS_TIMELINE_DETAIL_KEYS)[number];

export const opsTimelineStepSchema = z.object({
  id: z.string(),
  kind: z.enum(OPS_STEP_KINDS),
  outcome: z.enum(OPS_STEP_OUTCOMES),
  holdReason: z.string().nullable(),
  stepKey: z.string(),
  attempt: z.number().int().positive(),
  mode: z.enum(OPS_MODES).nullable(),
  /** `policy:<key>` or `user:<uuid>` — who the step acted as (AI-NATIVE §10). */
  principal: z.string().nullable(),
  /** The outbox row a confirm or act step opened; what a confirm button names (ORC-K4b). */
  actionId: z.string().nullable(),
  createdAt: z.string(),
  detail: z.partialRecord(z.enum(OPS_TIMELINE_DETAIL_KEYS), z.string()),
});
export type OpsTimelineStep = z.infer<typeof opsTimelineStepSchema>;

export const opsRunTimelineSchema = z.object({
  run: z.object({
    id: z.string(),
    playbookKey: z.string(),
    playbookVersion: z.number().int().positive(),
    state: z.enum(OPS_RUN_STATES),
    outcome: z.enum(OPS_RUN_OUTCOMES).nullable(),
    /** Why it ended `held`, `failed` or `cancelled` (`attempts_exhausted`, `stale_fact: position`, …). */
    reason: z.string().nullable(),
    dueAt: z.string(),
    createdAt: z.string(),
    endedAt: z.string().nullable(),
  }),
  /** Oldest first. At most `OPS_TIMELINE_MAX_STEPS`, the most recent ones, when `truncated`. */
  steps: z.array(opsTimelineStepSchema),
  truncated: z.boolean(),
});
export type OpsRunTimeline = z.infer<typeof opsRunTimelineSchema>;

/**
 * The most steps one timeline carries. An idling run re-checks a "not yet" hold every minute (ORC-K3b), so a
 * four-hour stop is ~240 verify steps; past this the desk shows the latest and says the start is cut.
 */
export const OPS_TIMELINE_MAX_STEPS = 500;

/** The keys of `detail` a screen may show, string values only. Pure. */
export function timelineDetail(detail: Readonly<Record<string, unknown>> | null): Partial<Record<OpsTimelineDetailKey, string>> {
  const out: Partial<Record<OpsTimelineDetailKey, string>> = {};
  if (!detail) return out;
  for (const k of OPS_TIMELINE_DETAIL_KEYS) {
    const v = detail[k];
    if (typeof v === "string") out[k] = v;
  }
  return out;
}
