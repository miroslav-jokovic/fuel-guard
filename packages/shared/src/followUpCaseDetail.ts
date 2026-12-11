import { z } from "zod";
import { recordId } from "./recordId.js";
import {
  COMMUNICATION_CHANNELS,
  COMMUNICATION_DIRECTIONS,
  COMMUNICATION_EVENT_KINDS,
  type CommunicationChannel,
  type CommunicationStatus,
} from "./communicationsContract.js";
import type { OpsStepKind, OpsStepOutcome } from "./ops/actionState.js";
import type { OpsRunState } from "./ops/runState.js";
import type { OpsEngineHold, OpsEngineWaitHold } from "./ops/playbookContract.js";
import type { OPS_WORKER_ESCALATED } from "./ops/worker.js";

/**
 * The case half of a follow-up's drawer (OPERATIONS-ORCHESTRATOR-PLAN ORC-C3): the messages about it and the
 * history of the playbook run working it, in the desk's words. Kept
 * out of followUpContract.ts, which sits at its line budget; that file's `followUpDetailSchema` carries
 * these fields.
 *
 * ── THE MESSAGES (D-ORC17) ─────────────────────────────────────────────────────────────────────────
 * One row per message in the communication ledger that names the case, or reached the case's driver or unit
 * since the problem was first seen (`readCaseCommunications`, modules/messaging/communicationsReads.ts). The
 * status is derived from the message's events by `communicationStatus` — never stored — so the desk shows
 * "read 14:31" from the same answer a briefing counts.
 */

/** The rule's call script (D-WD28): *Say* what the warning is, *Ask* the question. See `CallScript`. Moved here from
 * followUpContract.ts (at its line budget) when the drawer gained its bills (0770); that file's detail carries it. */
export const followUpCallScriptSchema = z.object({ say: z.string(), ask: z.string() });

export const FOLLOW_UP_COMMUNICATION_STATUSES = [...COMMUNICATION_EVENT_KINDS, "unknown"] as const satisfies readonly CommunicationStatus[];

export const followUpCommunicationSchema = z.object({
  id: recordId(),
  channel: z.enum(COMMUNICATION_CHANNELS),
  direction: z.enum(COMMUNICATION_DIRECTIONS),
  /** The phone or e-mail it went to or came from, as used for THIS message. */
  address: z.string().nullable(),
  /** True when the message names this case; false when it reached the case's driver or unit untagged. */
  tagged: z.boolean(),
  subject: z.string().nullable(),
  excerpt: z.string(),
  /** Who wrote it: a person's name, "Automatic check · idling", "Silvicom 360", or the driver for a reply. */
  author: z.string(),
  at: z.string(),
  status: z.enum(FOLLOW_UP_COMMUNICATION_STATUSES),
  statusAt: z.string().nullable(),
});
export type FollowUpCommunication = z.infer<typeof followUpCommunicationSchema>;

/** The channel, in the desk's words. */
export const FOLLOW_UP_COMMUNICATION_CHANNEL_LABELS: Record<CommunicationChannel, string> = {
  driver_app: "Driver app",
  sms: "Text",
  push: "Push",
  email: "Email",
  call: "Call",
};

/** What became of it, in the desk's words. `unknown`: no receipt recorded yet. */
export const FOLLOW_UP_COMMUNICATION_STATUS_LABELS: Record<CommunicationStatus, string> = {
  queued: "Queued",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Failed",
  replied: "Replied",
  opted_out: "Opted out",
  // A call's outcome (ORC-V1, 0721).
  answered: "Answered",
  voicemail: "Voicemail",
  no_answer: "No answer",
  busy: "Busy",
  completed: "Call ended",
  unknown: "No receipt yet",
};

// ─── The run's history (ORC-C3: "its run history", the timeline `readRunTimeline` reads, ORC-K4a) ──────

/** What a step was, in the desk's words. */
export const FOLLOW_UP_RUN_STEP_KIND_LABELS: Record<OpsStepKind, string> = {
  detect: "Noticed",
  verify: "Checked",
  act: "Acted",
  wait: "Waiting to recheck",
  recheck: "Rechecked",
  escalate: "Escalated",
  resolve: "Resolved",
  case: "Case",
  // The AI worker's turn (ORC-W1, D-ORC63): its thinking, a tool it used, what it decided, and the code rule
  // standing in when the AI could not run (D-ORC54).
  turn: "Worked on it",
  tool: "Used a tool",
  decide: "Decided",
  fallback: "Handled by the standard rule",
};

/** What became of it. `would_act` is Watch's record: what it WOULD have done, nothing sent (D-ORC11). */
export const FOLLOW_UP_RUN_STEP_OUTCOME_LABELS: Record<OpsStepOutcome, string> = {
  done: "done",
  would_act: "would have acted (watch only, nothing sent)",
  held: "held",
  awaiting_confirm: "waiting for a person to confirm",
  acted: "done",
  skipped: "skipped",
  error: "failed",
};

/** Where the run stands. */
export const FOLLOW_UP_RUN_STATE_LABELS: Record<OpsRunState, string> = {
  scheduled: "Scheduled",
  running: "Running",
  waiting: "Waiting",
  awaiting_confirm: "Waiting for a person to confirm",
  resolved: "Resolved",
  held: "Held",
  failed: "Failed",
  cancelled: "Cancelled",
};

/**
 * The engine's own hold reasons (OPS_ENGINE_HOLDS and the waiting ones, `OpsEngineWaitHold`, playbookContract.ts)
 * and the run-ending ones the runner writes (`attempts_exhausted`, `no_executor`, ORC-K3), in the desk's words. A stale or missing fact names
 * the fact after a colon (`stale_fact: position`), which the words keep.
 */
export const FOLLOW_UP_ENGINE_HOLD_LABELS: Record<OpsEngineHold | OpsEngineWaitHold | "attempts_exhausted" | "no_executor" | typeof OPS_WORKER_ESCALATED, string> = {
  stale_fact: "Data too old",
  missing_fact: "Data missing",
  driver_limit: "Driver's daily limit reached",
  org_limit: "Company's daily limit reached",
  attempts_exhausted: "Ran out of attempts",
  // ORC-C5: an AI worker's `decide: escalate` (OPS_WORKER_ESCALATED, ORC-W1).
  worker_escalated: "Handed to a person",
  no_executor: "Nothing can send this yet",
  // ORC-K6 (D-ORC35, D-ORC36, D-ORC38): the engine's holds that wait rather than end, assigned to lane K.
  in_shop: "Truck is in the shop",
  inactive: "Truck is not in service",
  driving: "Driver is driving",
  duty_unknown: "Driver's duty status not known",
  duty_disagree: "Driver's duty clock and logbook disagree",
  position_stale: "Truck's position too old to act on",
  position_changed: "Truck moved since it was checked",
  opted_out: "Driver opted out of these messages",
  deferred: "Waiting for its time",
  connector_stale: "A data feed is down",
};

/**
 * A hold reason in words. The engine's are labelled above. A playbook's own (`counting`, `at_yard`) read as the
 * playbook declares them (`holdLabels`, ORC-K4b): the API hands the drawer the run's playbook's labels, asked
 * of its declaration with `playbookHoldLabel` (ORC-C4), so the desk keeps no per-playbook table — that would
 * be a second registry. A hold the playbook left unlabelled shows as its key with spaces.
 */
export function runHoldText(reason: string, playbookLabels: Readonly<Record<string, string>> = {}): string {
  const [head, ...rest] = reason.split(":");
  const label = (FOLLOW_UP_ENGINE_HOLD_LABELS as Record<string, string>)[head!.trim()];
  const tail = rest.join(":").trim();
  if (label) return tail ? `${label}: ${tail.replace(/_/g, " ")}` : label;
  return playbookLabels[reason.trim()] ?? reason.replace(/_/g, " ");
}

export interface FollowUpRunStepGroup {
  kind: OpsStepKind;
  outcome: OpsStepOutcome;
  holdReason: string | null;
  /** Shadow's would-be refusal on a `would_act` (D-ORC110), or null; two different ones are two rows (ORC-C5c). */
  wouldStop: string | null;
  /** What woke the run early on a `wake_<event>` recheck (ORC-W2), or null; each wake is its own row. */
  woke: string | null;
  /** How many steps in a row said the same thing. */
  count: number;
  firstAt: string;
  lastAt: string;
}

/**
 * A run's steps for a person to read: consecutive steps that said the same thing (kind, outcome, hold
 * reason) become one row with a count and a span. An idling run re-checks a "not yet" hold once a minute
 * (ORC-K3b), so a four-hour stop is ~240 identical "Checked · held · counting" steps; the desk shows one
 * row, "×240, 10:02–14:01", and the steps where something changed stand out. Order kept (oldest first).
 */
export function groupRunSteps(steps: readonly { kind: OpsStepKind; outcome: OpsStepOutcome; holdReason: string | null; createdAt: string; detail?: { wouldStop?: string; woke?: string } }[]): FollowUpRunStepGroup[] {
  const out: FollowUpRunStepGroup[] = [];
  for (const s of steps) {
    const last = out[out.length - 1];
    const wouldStop = s.detail?.wouldStop || null;
    const woke = s.detail?.woke || null;
    if (last && !woke && last.kind === s.kind && last.outcome === s.outcome && last.holdReason === s.holdReason && last.wouldStop === wouldStop && !last.woke) {
      last.count += 1;
      last.lastAt = s.createdAt;
    } else out.push({ kind: s.kind, outcome: s.outcome, holdReason: s.holdReason, wouldStop, woke, count: 1, firstAt: s.createdAt, lastAt: s.createdAt });
  }
  return out;
}
