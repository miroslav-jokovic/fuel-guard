import type { DriverHoldReason, DriverSendRefusal } from "./driverMessagingContract.js";
import { FOLLOW_UP_ENGINE_HOLD_LABELS, FOLLOW_UP_RUN_STEP_KIND_LABELS, FOLLOW_UP_RUN_STEP_OUTCOME_LABELS, runHoldText } from "./followUpCaseDetail.js";
import { FOLLOW_UP_NEEDS_CALL_LABELS } from "./followUpNeedsCall.js";
import type { OpsStepKind, OpsStepOutcome } from "./ops/actionState.js";
import type { OpsWokeBy } from "./ops/wake.js";

/**
 * What Shadow's `would_act` would have met at the executor, in the desk's words (D-ORC110; ORC-C5c). Shadow asks the
 * executor's own doors without sending and records the answer as the step's `wouldStop` (runnerRails.ts
 * `shadowStop`): null when the action would have gone, else why it would not. The desk said "would have acted" for
 * both — measured 2026-12-05 on production, the first worker turns' two Shadow texts both carried `no_executor`,
 * so the desk claimed a text that `on` could not have sent. A Shadow record now reads as `on`'s would have.
 *
 * The codes are the executor's: the driver line's refusals and holds (`DriverSendRefusal`, `DriverHoldReason`), the
 * category opt-out, the runner's `no_executor`, and `unchecked` (a driver-facing executor that cannot say yet —
 * "a measured gap, never fine", runtime.ts). The words reuse the engine's and the needs-call panel's where they
 * exist; the rest are said here because the driver line's own words are server text (`modules/messaging/
 * driverLine.ts`), the same gap FOLLOW_UP_NEEDS_CALL_LABELS names and hands to lane M. An unlisted code reads as
 * itself with spaces, like an unlabelled hold.
 */
export type FollowUpWouldStop = DriverSendRefusal | DriverHoldReason | "opted_out" | "no_executor" | "unchecked";

const sentence = (s: string) => s.replace(/\.$/, "");

export const FOLLOW_UP_WOULD_STOP_LABELS: Record<FollowUpWouldStop, string> = {
  opted_out: FOLLOW_UP_NEEDS_CALL_LABELS.opted_out,
  not_agreed: sentence(FOLLOW_UP_NEEDS_CALL_LABELS.not_agreed),
  stopped: sentence(FOLLOW_UP_NEEDS_CALL_LABELS.stopped),
  no_executor: FOLLOW_UP_ENGINE_HOLD_LABELS.no_executor,
  unchecked: "Not checked: this sender cannot yet say whether it would have gone",
  quiet_hours: "Outside texting hours where the truck is",
  error_before_send: "Our system failed before sending",
  unknown_driver: "The driver is not on file",
  no_app_login: "The driver has never signed in to the app",
  no_live_app: "The driver's app is not running",
  no_phone: "No phone number on file",
  texting_off: "Texting drivers is not set up",
  provider_refused: "The text provider refused it",
  no_carrier_name: "No carrier name to sign the text with",
};

/** Shadow's would-be refusal in words, or null when the action would have gone. */
export function wouldStopText(code: string | null | undefined): string | null {
  if (!code) return null;
  return (FOLLOW_UP_WOULD_STOP_LABELS as Record<string, string>)[code] ?? code.replace(/_/g, " ");
}

/** The Shadow outcome when the executor would have stopped it; `would_act`'s own label is for one that would have gone. */
export const FOLLOW_UP_WOULD_STOP_OUTCOME = "would have been stopped (watch only, nothing sent)";

/**
 * What woke a run before its recheck (ORC-W2, 0719/0725): the `wake_<event>` recheck step's `woke`, in words. Before this
 * the desk said "Rechecked · done" for a driver's reply, the one event a dispatcher most needs to see.
 */
export const FOLLOW_UP_WAKE_LABELS: Record<OpsWokeBy, string> = {
  replied: "The driver replied, so it looked again straight away",
  "call:summary": "The call with the driver ended, so it looked again straight away",
};

/**
 * One engine step's row text — "Checked · held: counting", "Acted · would have been stopped (watch only, nothing
 * sent): Nothing can send this yet". The drawer's engine rows and an engine step inside a worker turn say the same.
 */
export function runStepText(s: { kind: OpsStepKind; outcome: OpsStepOutcome; holdReason: string | null; wouldStop?: string | null; woke?: string | null }, holdLabels: Readonly<Record<string, string>> = {}): string {
  if (s.kind === "recheck" && s.woke) return (FOLLOW_UP_WAKE_LABELS as Record<string, string>)[s.woke] ?? `Woken early: ${s.woke.replace(/_/g, " ")}`;
  const stop = s.outcome === "would_act" ? wouldStopText(s.wouldStop) : null;
  const what = `${FOLLOW_UP_RUN_STEP_KIND_LABELS[s.kind]} · ${stop ? FOLLOW_UP_WOULD_STOP_OUTCOME : FOLLOW_UP_RUN_STEP_OUTCOME_LABELS[s.outcome]}`;
  if (stop) return `${what}: ${stop}`;
  return s.holdReason ? `${what}: ${runHoldText(s.holdReason, holdLabels)}` : what;
}
