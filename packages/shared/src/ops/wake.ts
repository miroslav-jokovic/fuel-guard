/**
 * What wakes a sleeping run before its recheck (OPERATIONS-ORCHESTRATOR-PLAN ORC-W2; migrations 0719, 0725
 * `ops_wake_from_events`; orchestrator-log/2026-12-04-orc-w2-wakes.md).
 *
 * The runner's tick sweeps the communications ledger: an event matching one of these, on a communication a run placed
 * (`communications.run_id`), makes that run due now — once per event. An entry names a kind, and a key when the kind
 * alone is too wide. A channel that records its events in the ledger wakes runs without importing the ops module; a
 * new one is added HERE, never in the SQL.
 *
 * `opted_out` is never one: a STOP does not wake a run to act (ORC-W2's test). The function refuses a list that names
 * it and skips any event whose detail says `optedOut: true`; `wake.test.ts` pins that this list does not name it — the
 * run meets the opt-out at its own recheck, where the harness and the executor's doors hold (D-ORC51).
 *
 * A person's approval is not here: 0701's `ops_confirm_action` already schedules its run due now.
 */
export interface OpsWakeEvent {
  readonly kind: string;
  /** Only events under this key wake; absent, every event of the kind does. */
  readonly key?: string;
}

/**
 * The key lane V's voice webhooks record a call's one summary under (`messaging/voice/callEvents.ts` `settleCall`,
 * 0721), after the line closed and the outcome is known. Its other `completed` events (the line's status, Telnyx's
 * cost) must not wake a run: the first comes before the summary exists, so the turn it woke would be blind.
 */
export const OPS_CALL_SUMMARY_EVENT_KEY = "call:summary";

export const OPS_WAKE_EVENTS = [
  /** A driver's text reply on the run's message (`recordDriverLineInbound`), one event per answer. */
  { kind: "replied" },
  /** An AI call the run placed has ended and its outcome is recorded (ORC-V1). */
  { kind: "completed", key: OPS_CALL_SUMMARY_EVENT_KEY },
] as const satisfies readonly OpsWakeEvent[];

/**
 * What a wake step's `woke` says (0725): the entry's key when it names one, else its kind — `replied`, `call:summary`.
 * The desk's words for each are keyed on this (followUpRunStepText.ts), so a new entry is a compile error there.
 */
type WakeEntry = (typeof OPS_WAKE_EVENTS)[number];
export type OpsWokeBy = WakeEntry extends infer E ? (E extends { readonly key: infer K extends string } ? K : E extends { readonly kind: infer K extends string } ? K : never) : never;

/**
 * How far back each sweep looks, minutes. Twenty ticks: a tick missed, a deploy's restart or a run that was mid-turn
 * when the answer came is still seen by a later sweep; each answer's `wake_<event>` step keeps the overlap from waking
 * a run twice. Under 0719's one-day ceiling.
 */
export const OPS_WAKE_LOOKBACK_MIN = 10;

/** The step a wake writes on its run: `wake_<event id without dashes>`, kind `recheck` (0719). */
export const OPS_WAKE_STEP_PREFIX = "wake_";
