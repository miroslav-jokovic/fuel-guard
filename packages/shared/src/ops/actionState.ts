import { isRecordId } from "../recordId.js";

/**
 * One attempt to perform a capability — its status on `ops_actions` — and the step rows a run writes.
 *
 * ── Why the "step state machine" is here, on the action ──────────────────────────────────────────
 * `ops_playbook_steps` is append-only (plan §8.3 ORC-K2): a step row is written once, BEFORE its effect,
 * with unique `(run_id, step_key, attempt)`, and never edited. Something that never changes has no state
 * machine. What does change is the outside call the step started — pending, sent, then a result — and that
 * lives on the action row, mirroring `efs_card_mutations`' statuses, where `sent` with no confirmation has
 * been shown to operators as "Unverified" since the 2026-08 card-control work. Lane K decision, recorded in
 * `orchestrator-log/2026-12-02-ORC-K0.md`.
 *
 *   pending ──mark_sent──► sent ──succeed──► succeeded
 *      │  ▲                 ├──fail──────► failed
 *      │  └──────defer──────┤ (the executor sent nothing: not now, until a time — D-ORC38)
 *      │                    ├──cancel────► cancelled (the executor sent nothing, and never will: an opt-out)
 *      │                    ├──expire────► expired (deferred past the playbook's maxDeferMin)
 *      │                    └──mark_unverified──► unverified ──reconciled──► succeeded
 *      ├──fail──► failed                              └──fail──► failed (the reconcile proved it never landed)
 *      ├──defer──► pending (held before the call: its not-before moves)
 *      ├──cancel──► cancelled (the gate holds now, the mode fell, or the run ended — nothing was sent)
 *      └──expire──► expired
 *
 * `unverified` is never re-sent automatically (D-ORC15) — a Samsara message returns no id, and a duplicate
 * message to a driver is exactly the harm the idempotency key exists to prevent.
 *
 * ── ORC-K6 (D-ORC38): a deferred action is not a failure ──────────────────────────────────────────────
 * `defer`, `cancel` and `expire` leave `sent` only because the EXECUTOR said, definitively, that nothing went
 * out (quiet hours, a 429's Retry-After, the app's motion lock, an opt-out). `mark_sent` is written before
 * every call (the outbox discipline), so "nothing went out" has to be able to undo it; 0704 clears `sent_at`
 * on all three, so the evidence's sends (0703, `sent_at is not null`) never count a message nobody received.
 * A `defer` goes through 0704 `ops_defer_action` alone, which records the time and enforces `maxDeferMin`.
 */

export const OPS_ACTION_STATUSES = ["pending", "sent", "succeeded", "failed", "unverified", "cancelled", "expired"] as const;
export type OpsActionStatus = (typeof OPS_ACTION_STATUSES)[number];

export type OpsActionEventType = "mark_sent" | "succeed" | "fail" | "mark_unverified" | "reconciled" | "defer" | "cancel" | "expire";
export const OPS_ACTION_EVENT_TYPES: readonly OpsActionEventType[] = ["mark_sent", "succeed", "fail", "mark_unverified", "reconciled", "defer", "cancel", "expire"];

export const OPS_ACTION_TRANSITIONS: Readonly<Record<OpsActionStatus, Partial<Record<OpsActionEventType, OpsActionStatus>>>> = {
  pending: { mark_sent: "sent", fail: "failed", defer: "pending", cancel: "cancelled", expire: "expired" },
  sent: { succeed: "succeeded", fail: "failed", mark_unverified: "unverified", defer: "pending", cancel: "cancelled", expire: "expired" },
  unverified: { reconciled: "succeeded", fail: "failed" },
  succeeded: {},
  failed: {},
  cancelled: {},
  expired: {},
};

/** Statuses an action never leaves: its outcome is settled (0704 sets `settled_at` on exactly these). */
export const OPS_ACTION_SETTLED: readonly OpsActionStatus[] = ["succeeded", "failed", "cancelled", "expired"];

/**
 * A PERSON's decision on an action a run prepared in `confirm` (ORC-K4b, 0701 `ops_confirm_action`). Not a
 * status move the runner makes, so not in `OPS_ACTION_TRANSITIONS`: `approved` leaves the action `pending`
 * until the last approver it needs (two for `second_approver`, D-ORC13), `rejected` fails it. Each is an
 * `ops_action_events` row naming who decided — the record D-ORC11's confirm → act evidence counts.
 */
export const OPS_ACTION_DECISIONS = ["approved", "rejected"] as const;
export type OpsActionDecision = (typeof OPS_ACTION_DECISIONS)[number];

/**
 * A send found harmful (D-ORC33, ORC-K5, 0703): by the machine checker after the send. Not a status move either: the
 * action's status stays what it was, and the event is the one record ORC-K6 reads to open the urgent engine case.
 * Written only by 0703's `ops_record_harm_check`; a reviewer's harm went with `ops_record_review` (0723, D-ORC113).
 */
export const OPS_ACTION_HARM_EVENTS = ["harm_flagged"] as const;

export type OpsActionTransition = { ok: true; status: OpsActionStatus } | { ok: false; reason: string };

export function transitionAction(status: OpsActionStatus, event: OpsActionEventType): OpsActionTransition {
  const next = OPS_ACTION_TRANSITIONS[status][event];
  return next ? { ok: true, status: next } : { ok: false, reason: `cannot ${event} a ${status} action` };
}

// ─── Idempotency ───────────────────────────────────────────────────────────────────────────────

const STEP_KEY_RE = /^[a-z][a-z0-9_]{0,62}$/;

/**
 * `run:<run_id>:<step_key>:<attempt>` — deterministic, so a replayed step computes the same key and finds
 * the row instead of repeating the call (D-ORC14; brandur.org, Stripe). Written BEFORE the outside call.
 */
export function opsIdempotencyKey(runId: string, stepKey: string, attempt: number): string {
  if (!isRecordId(runId)) throw new Error(`runId must be a uuid, got "${runId}"`);
  if (!STEP_KEY_RE.test(stepKey)) throw new Error(`stepKey must be lower snake case, got "${stepKey}"`);
  if (!Number.isInteger(attempt) || attempt < 1) throw new Error(`attempt must be an integer ≥ 1, got ${attempt}`);
  return `run:${runId.toLowerCase()}:${stepKey}:${attempt}`;
}

export function parseOpsIdempotencyKey(key: string): { runId: string; stepKey: string; attempt: number } | null {
  const m = /^run:([0-9a-f-]{36}):([a-z][a-z0-9_]{0,62}):([1-9][0-9]*)$/.exec(key);
  if (!m || !isRecordId(m[1]!)) return null;
  return { runId: m[1]!, stepKey: m[2]!, attempt: Number(m[3]) };
}

// ─── Steps ─────────────────────────────────────────────────────────────────────────────────────

/**
 * detect → verify → act → wait → recheck → resolve | escalate (plan §0), plus the case write; then the AI worker's
 * turn · tool · decide · fallback (v2 D-ORC63, migration 0714). Readers parse with this list, so the four ship here
 * before any writer does — a reader that met an unknown kind would refuse the whole timeline.
 */
export const OPS_STEP_KINDS = ["detect", "verify", "act", "wait", "recheck", "escalate", "resolve", "case", "turn", "tool", "decide", "fallback"] as const;
export type OpsStepKind = (typeof OPS_STEP_KINDS)[number];

/**
 * What a step row says happened, once.
 *
 * - `would_act` — the `watch` record (D-ORC11): the gate said act, the mode said no. Counted by D-ORC26 and
 *   reviewed for promotion; never a send.
 * - `held` — the gate or a limit said no, with the reason on the row.
 * - `awaiting_confirm` — `confirm` mode prepared the action for a person.
 * - `acted` — an action row was opened (its own status says what became of it).
 * - `skipped` — a kill switch or mode `off` was read immediately before the action (D-ORC11).
 */
export const OPS_STEP_OUTCOMES = ["done", "would_act", "held", "awaiting_confirm", "acted", "skipped", "error"] as const;
export type OpsStepOutcome = (typeof OPS_STEP_OUTCOMES)[number];
