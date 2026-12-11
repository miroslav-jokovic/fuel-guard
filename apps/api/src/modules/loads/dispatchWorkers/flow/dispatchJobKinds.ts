import type { JobKind } from "../../../org/index.js";

/**
 * The job kinds the `dispatch` lane claims, and no other process does (DISPATCH-WORKERS-PLAN D-DSW73,
 * DSW-R0). This list is the ONE place a kind is given to the lane: the lane's claim loop
 * (`queue/dispatchLane.ts`) claims exactly these, and the general queue consumer (`worker.ts`) leaves
 * exactly these alone, so the two can never compete for a row.
 *
 * Empty on purpose until DSW-F1b adds the flow's job (D-DSW27): R0 builds the lane, its container and its
 * memory limit, and nothing yet runs in it. The research job, the rate-confirmation read (DSW-B1/B0) and
 * the market jobs join here as each is built, each with its handler in the same PR.
 *
 * A kind on this list is born as a ROW and never executed inline by `dispatchJob` (E25: nothing of this
 * plan is started from a request). Production runs `JOB_EXECUTION_MODE=inprocess`, where `dispatchJob`
 * runs a handler in the caller's process — the very thing D-DSW73's own container exists to prevent, since
 * a document read must not crash the worker that holds every other scheduler.
 */
export const DISPATCH_JOB_KINDS: readonly JobKind[] = [];

export function isDispatchKind(kind: JobKind): boolean {
  return DISPATCH_JOB_KINDS.includes(kind);
}
