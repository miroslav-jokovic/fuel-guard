import { z } from "zod";
import { OPS_STEP_KINDS, OPS_STEP_OUTCOMES } from "./actionState.js";
import { OPS_MODES } from "./modes.js";
import { OPS_RUN_OUTCOMES, OPS_RUN_STATES } from "./runState.js";
import { OPS_DECIDE_OUTCOMES, OPS_HARNESS_CHECKS, OPS_TURN_FAILURES, opsDecideSchema, type OpsTurnStepKind } from "./worker.js";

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
   * act `would_act` (D-ORC110): what the executor's own doors would have answered in Shadow — `not_agreed`,
   * `stopped`, `opted_out`, `quiet_hours`, `unchecked` — a reason code, never a value. The desk's "needs a person to
   * call" reads it (followUpNeedsCall.ts, ORC-C5b).
   */
  "wouldStop",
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

/**
 * What one AI worker step (`turn · tool · decide · fallback`, 0714, D-ORC63) says, for the desk's timeline in words
 * (ORC-C5, D-ORC57 "the problem's desk row shows the worker's timeline"). The runner's `detail` for these kinds is
 * not flat strings (`runTurn.ts`: `factIds` is a list, `decision` an object, `acted` a boolean), so it does not fit
 * `OPS_TIMELINE_DETAIL_KEYS`; this is the same rule in a typed shape — only the fields named here reach a screen.
 *
 * Left out on purpose: an action tool's `input` (the message the model wrote is the ledger's, and the desk's Messages
 * section shows what was actually sent), the cited fact ids themselves (only how many: an id means nothing to a
 * person), the turn's `ai` record (cost and prompt data), and a fallback's `why` (an API error's text, not words).
 */
export const opsTimelineWorkerSchema = z.object({
  /** turn: which model call of the turn, from 1. */
  round: z.number().int().positive().nullable(),
  /** tool: the tool's name as the model called it (`vehicle_now`, `messaging_notify_driver`). */
  tool: z.string().nullable(),
  toolKind: z.enum(["read", "action"]).nullable(),
  /** tool (read): how many facts it returned. decide: how many it cited. */
  factCount: z.number().int().nonnegative().nullable(),
  /** tool (action) `held`: the harness check that said no (D-ORC51); its words are `OPS_HARNESS_WORDS`. */
  heldBy: z.enum(OPS_HARNESS_CHECKS).nullable(),
  /** tool (action) `done`: the capability it became. */
  capability: z.string().nullable(),
  /**
   * decide: how the turn ended, in the worker's own words (`summary`, and `reason` for escalate and legit). A
   * `waiting` turn's minutes are not carried: the step holds what the model asked, and the harness clamps it to the
   * card's bounds after (`runTurn.ts`), so the wait step's own time is the true one.
   */
  decision: z
    .object({
      outcome: z.enum(OPS_DECIDE_OUTCOMES),
      summary: z.string(),
      reason: z.string().nullable(),
    })
    .nullable(),
  /** fallback: why the turn could not finish, and whether it had already acted (then it waits instead, D-ORC54). */
  fallback: z.object({ reason: z.enum(OPS_TURN_FAILURES), acted: z.boolean() }).nullable(),
});
export type OpsTimelineWorker = z.infer<typeof opsTimelineWorkerSchema>;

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
  /** An AI worker step's own record (`timelineWorker`); null for the engine's eight kinds and for an older reader. */
  worker: opsTimelineWorkerSchema.nullable().default(null),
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

const WORKER_KINDS: ReadonlySet<string> = new Set<OpsTurnStepKind>(["turn", "tool", "decide", "fallback"]);
const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const pick = <T extends string>(list: readonly T[], v: unknown): T | null => (typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : null);

/**
 * A worker step's `detail` (written by `modules/ops/turn/runTurn.ts`) cut to `opsTimelineWorkerSchema`; null for any
 * other kind. Pure and forgiving: a row a later writer shaped differently loses the field, never the timeline.
 */
export function timelineWorker(kind: string, detail: Readonly<Record<string, unknown>> | null): OpsTimelineWorker | null {
  if (!WORKER_KINDS.has(kind)) return null;
  const d = detail ?? {};
  const out: OpsTimelineWorker = { round: null, tool: null, toolKind: null, factCount: null, heldBy: null, capability: null, decision: null, fallback: null };
  if (kind === "turn" && typeof d.round === "number" && Number.isInteger(d.round) && d.round > 0) out.round = d.round;
  if (kind === "tool") {
    out.tool = str(d.tool);
    out.toolKind = pick(["read", "action"] as const, d.kind);
    out.factCount = Array.isArray(d.factIds) ? d.factIds.length : null;
    out.heldBy = pick(OPS_HARNESS_CHECKS, d.held);
    out.capability = str(d.capability);
  }
  if (kind === "decide") {
    const p = opsDecideSchema.safeParse(d.decision);
    if (p.success) {
      const v = p.data;
      out.decision = {
        outcome: v.outcome,
        summary: v.summary,
        reason: "reason" in v ? v.reason : null,
      };
      out.factCount = "factIds" in v ? v.factIds.length : null;
    }
  }
  if (kind === "fallback") {
    const reason = pick(OPS_TURN_FAILURES, d.reason);
    if (reason) out.fallback = { reason, acted: d.acted === true };
  }
  return out;
}
