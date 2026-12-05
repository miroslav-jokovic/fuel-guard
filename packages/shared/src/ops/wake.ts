/**
 * What wakes a sleeping run before its recheck (OPERATIONS-ORCHESTRATOR-PLAN ORC-W2; migration 0719
 * `ops_wake_from_ledger`; orchestrator-log/2026-12-04-orc-w2-wakes.md).
 *
 * The runner's tick sweeps the communications ledger: an event of one of these kinds, on a message a run sent
 * (`communications.run_id`), makes that run due now — once per event. A channel that records its answers in the
 * ledger wakes runs without importing the ops module; a new kind is added HERE, never in the SQL.
 *
 * `opted_out` is never one: a STOP does not wake a run to act (ORC-W2's test). The function refuses a list that names
 * it, and `wake.test.ts` pins that this list does not — the run meets the opt-out at its own recheck, where the
 * harness holds (D-ORC51).
 *
 * A person's approval is not here: 0701's `ops_confirm_action` already schedules its run due now.
 */
export const OPS_WAKE_EVENT_KINDS = [
  /** A driver's text reply on the run's message (`recordDriverLineInbound`). */
  "replied",
] as const;
export type OpsWakeEventKind = (typeof OPS_WAKE_EVENT_KINDS)[number];

/**
 * How far back each sweep looks, minutes. Twenty ticks: a tick missed, a deploy's restart or a run that was mid-turn
 * when the answer came is still seen by a later sweep; each answer's `wake_<event>` step keeps the overlap from waking
 * a run twice. Under 0719's one-day ceiling.
 */
export const OPS_WAKE_LOOKBACK_MIN = 10;

/** The step a wake writes on its run: `wake_<event id without dashes>`, kind `recheck` (0719). */
export const OPS_WAKE_STEP_PREFIX = "wake_";
