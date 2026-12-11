import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { registerAllHandlers } from "./handlers/index.js";
import { startQueueWorker, type QueueWorkerOpts } from "./worker.js";
import { DISPATCH_JOB_KINDS } from "../modules/loads/index.js";
import type { JobKind } from "../modules/org/index.js";

/**
 * The `dispatch` lane's claim loop (DISPATCH-WORKERS-PLAN D-DSW73, DSW-R0).
 *
 * It runs only in the process that holds the lane's lease (schedulers.ts → `startLane`), which is the
 * `worker-dispatch` container (infra/server/compose.yml): one holder fleet-wide, under the rules of
 * docs/WORKER-DEPLOYMENT.md. Losing the lease exits the process, so a second copy never claims beside it.
 *
 * It is the queue consumer's own loop (`startQueueWorker`), given the dispatch kinds only — not a third
 * executor. `inprocessDrain.ts` says what a hand-rolled copy cost on 2026-09-05 (no lease renewal, no
 * progress); `executeJob` owns both. It runs in either JOB_EXECUTION_MODE: its kinds are always born as
 * rows (dispatchJobKinds.ts), so in `inprocess` mode nothing else would ever claim them.
 *
 * ── WHY ONE AT A TIME ───────────────────────────────────────────────────────────────────────────────────
 * The container is limited at 1.75 GB (D-DSW116, Q-DSW37 (b)). DSW-R0 measured a read of a document's text
 * layer at 0.55 – 0.59 GB for a planted three-page rate confirmation and 1.40 – 1.46 GB for the largest
 * file the intake accepts, each as the whole container's peak (orchestrator-log/2026-12-09-DSW-R0-reader-
 * memory.md). Two of the largest at once do not fit in 1.75 GB, so the lane runs one job at a time. A
 * higher number needs a measured peak per kind first.
 *
 * ── WHY SECONDS ─────────────────────────────────────────────────────────────────────────────────────────
 * D-DSW73 asks for a claim loop measured in seconds, against the general drain's two minutes: a truck
 * coming free should not wait a tick to be researched. The consumer's poll is 2 s plus up to 2 s of jitter,
 * and it claims again at once while work remains.
 */
export const DISPATCH_LANE_POLL_MS = 2_000;

/** Long enough for a document read and its model calls; the consumer renews at a third of it. */
export const DISPATCH_LANE_LEASE_SECONDS = 300;

/** The claim loop's options, derived from the one kinds list. Pure; exported for its test. */
export function dispatchLaneOpts(kinds: readonly JobKind[]): QueueWorkerOpts | null {
  if (kinds.length === 0) return null;
  return {
    workerId: "dispatch-lane",
    kinds: [...kinds],
    leaseSeconds: DISPATCH_LANE_LEASE_SECONDS,
    pollMs: DISPATCH_LANE_POLL_MS,
  };
}

export function startDispatchLane(env: Env): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  const opts = dispatchLaneOpts(DISPATCH_JOB_KINDS);
  if (!opts) {
    // Held and idle until DSW-F1b gives the lane its first kind: the lease still shows `held` on
    // /api/version, which is what proves the container is deployed and running before anything uses it.
    console.log("[dispatch-lane] lane held; no dispatch job kinds yet (DSW-F1b adds the flow job)");
    return;
  }
  registerAllHandlers(); // idempotent (Map.set), as the drains do
  startQueueWorker(getSupabaseAdmin(env), env, opts);
  console.log(`[dispatch-lane] claiming ${opts.kinds!.join(", ")} one at a time, every ${DISPATCH_LANE_POLL_MS / 1000}s`);
}
