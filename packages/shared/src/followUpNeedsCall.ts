import type { DriverSendRefusal } from "./driverMessagingContract.js";
import { FOLLOW_UP_ENGINE_HOLD_LABELS } from "./followUpCaseDetail.js";
import type { OpsExecutionHold } from "./ops/playbookContract.js";
import type { OpsTimelineStep } from "./ops/runTimeline.js";
import { OPS_HARNESS_WORDS, type OpsHarnessCheck } from "./ops/worker.js";

/**
 * "Needs a person to call" (OPERATIONS-ORCHESTRATOR-PLAN D-ORC56, D-ORC92; coordinator, 2026-12-04): an automatic
 * check that cannot text this driver — no consent at this number, a STOP, an opt-out of the message's category — can
 * do nothing more for the problem itself. D-ORC56: "a driver with neither gets nothing but a desk problem"; D-ORC92
 * puts that problem on dispatch's desk, where the act is a phone call. The desk says so in so many words, beside the
 * number, instead of leaving a dispatcher to read it out of a hold code.
 *
 * ── WHERE IT IS READ FROM (the step records; no new column) ──────────────────────────────────────────────
 * - `on`: an opt-out ends the run `held: opted_out` (runner.ts, the executor's `held`, D-ORC37); the run's reason.
 * - a worker's action the harness refused `no_consent` (D-ORC51 check 7): the tool step's `heldBy` (C5's record).
 * - Shadow: the `would_act` step's `wouldStop` (D-ORC110) — what the executor's own doors would have answered:
 *   `not_agreed`, `stopped`, `opted_out`. Said as "would need", because in Shadow nothing was sent either way.
 * Only the NEWEST attempt to reach the driver counts: a driver who agreed since, and was texted, needs no call.
 *
 * ⚠ Not visible yet, handed to lane M (orchestrator-log 2026-12-04-ORC-C5b.md): in `on`, a send refused for
 * `not_agreed` or `stopped` is `failed` (notifyDriverExecutor.ts `opsExecutionOfNotify`), which records nothing on a
 * step, so the desk cannot tell it from a provider error. Mapped to a recorded hold, as `opted_out` is, it reads here
 * with no change.
 */
export const FOLLOW_UP_NEEDS_CALL_REASONS = ["opted_out", "no_consent", "not_agreed", "stopped"] as const satisfies readonly (
  | OpsExecutionHold
  | OpsHarnessCheck
  | DriverSendRefusal
)[];
export type FollowUpNeedsCallReason = (typeof FOLLOW_UP_NEEDS_CALL_REASONS)[number];

/**
 * The ones a RUN can be held for (its `reason`, which the colour reads): the engine's consent hold and the harness's.
 * `not_agreed` and `stopped` are the executor's refusal codes, read only where they are unambiguous — Shadow's
 * `wouldStop` — because a run held `stopped` may be a playbook's own hold of that name, which says nothing of a STOP.
 */
export const FOLLOW_UP_NEEDS_CALL_RUN_HOLDS = ["opted_out", "no_consent"] as const satisfies readonly FollowUpNeedsCallReason[];

/**
 * Why, in the desk's words. `opted_out` and `no_consent` are the engine's and the harness's own words; `not_agreed`
 * and `stopped` exist only as the driver line's server-side refusal text (`modules/messaging/driverLine.ts`), so they
 * are said here until lane M moves those words into the shared contract.
 */
export const FOLLOW_UP_NEEDS_CALL_LABELS: Record<FollowUpNeedsCallReason, string> = {
  opted_out: FOLLOW_UP_ENGINE_HOLD_LABELS.opted_out,
  no_consent: OPS_HARNESS_WORDS.no_consent,
  not_agreed: "The driver has not agreed to texts at this number.",
  stopped: "The driver replied STOP to our texts.",
};

const isIn = (list: readonly string[], v: string | null | undefined): v is string => !!v && list.includes(v.split(":")[0]!.trim());
const isReason = (v: string | null | undefined): v is FollowUpNeedsCallReason => isIn(FOLLOW_UP_NEEDS_CALL_REASONS, v);
/** A run's or a held step's hold that means "cannot text" (`FOLLOW_UP_NEEDS_CALL_RUN_HOLDS`). */
export const isNeedsCallHold = (v: string | null | undefined): boolean => isIn(FOLLOW_UP_NEEDS_CALL_RUN_HOLDS, v);
const reasonOf = (v: string): FollowUpNeedsCallReason => v.split(":")[0]!.trim() as FollowUpNeedsCallReason;

type Step = Pick<OpsTimelineStep, "kind" | "outcome" | "holdReason" | "detail" | "mode"> & { worker?: OpsTimelineStep["worker"] };

/**
 * Whether the case needs a person to call because the check cannot text the driver, and why; null when it can, or
 * nothing has tried. `shadow`: the run is in Shadow, so the call "would be" needed once the check is on.
 */
export function needsCall(timeline: { run: { state: string; reason: string | null }; steps: readonly Step[] }): { reason: FollowUpNeedsCallReason; why: string; shadow: boolean } | null {
  const said = (r: FollowUpNeedsCallReason, shadow: boolean) => ({ reason: r, why: FOLLOW_UP_NEEDS_CALL_LABELS[r], shadow });
  if (timeline.run.state === "held" && isNeedsCallHold(timeline.run.reason)) return said(reasonOf(timeline.run.reason!), false);
  for (let i = timeline.steps.length - 1; i >= 0; i--) {
    const s = timeline.steps[i]!;
    if (s.kind === "act" && s.outcome === "would_act") return isReason(s.detail.wouldStop) ? said(reasonOf(s.detail.wouldStop), true) : null;
    if (s.kind === "act" && s.outcome === "acted") return null;
    if (s.kind === "verify" && s.outcome === "held" && s.detail.capability) return isNeedsCallHold(s.holdReason) ? said(reasonOf(s.holdReason!), s.mode === "watch") : null;
    if (s.kind === "tool" && s.worker?.toolKind === "action" && s.outcome === "held") {
      // The harness runs in Shadow too (D-ORC110): a refusal in `watch` is a call that WOULD be needed.
      if (s.worker.heldBy === "no_consent") return said("no_consent", s.mode === "watch");
      continue; // another refusal (quiet hours, driving): the newest real attempt still decides
    }
  }
  return null;
}
