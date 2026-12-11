// RW-R5 (REPAIR-WORKER-PLAN; orders-v 15–18): the road worker's closing loop, on migration 0774's doors.
// Slice 1 here: a 360 order drafted for the case reached `completed` → the case closes `repaired_in_shop`. It is the
// CODE rule's act (`repairsRuntime.plan`), and the worker's `skipTurn` keeps the model out of it: a completed order is
// a fact, and a turn could only add cost or a wrong answer.
import type { SupabaseClient } from "@supabase/supabase-js";
import { closeBreakdownOnCompletionAction, REPAIRS_POLICY, type RepairsRunFacts } from "@silvicom/shared";
import { closeBreakdownOnCompletionAsPolicy, isBreakdownFailure } from "../../../modules/roadrepair/index.js";
import type { OpsActionExecutor, OpsPlannedAction, OpsRunRow } from "../../../modules/ops/index.js";

export const REPAIRS_CLOSE_ON_COMPLETION_STEP = "close_on_completion";

/** The close, at the case's version for the run; null when the facts lack what 0774 needs (the caller hands off). */
export function repairsClosePlan(f: RepairsRunFacts, run: OpsRunRow): OpsPlannedAction | null {
  const order = f.case.completedOrderId ?? null;
  const version = f.case.version ?? null;
  if (!order || version === null || !run.subject_id) return null;
  return {
    stepKey: REPAIRS_CLOSE_ON_COMPLETION_STEP,
    capability: closeBreakdownOnCompletionAction.key,
    request: { breakdownId: run.subject_id, version, runId: run.id, repairWorkOrderId: order },
    driverId: null,
  };
}

/** The executor the runner registers under `roadrepair.close_on_completion`. */
export function closeBreakdownOnCompletionExecutor(admin: SupabaseClient): OpsActionExecutor {
  const KEY = closeBreakdownOnCompletionAction.key;
  return {
    async execute({ orgId, request }) {
      const parsed = closeBreakdownOnCompletionAction.input.safeParse(request);
      if (!parsed.success) return { kind: "failed", error: `${KEY}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` };
      const r = parsed.data;
      let out: Awaited<ReturnType<typeof closeBreakdownOnCompletionAsPolicy>>;
      try {
        out = await closeBreakdownOnCompletionAsPolicy(admin, orgId, REPAIRS_POLICY, r.runId, r.breakdownId, r.version, r.repairWorkOrderId);
      } catch (e) {
        // May have landed before the error: `unknown`, never repeated (D-ORC15); a repeat is refused anyway (BD003).
        return { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
      }
      // A refusal — moved on (BD002), not at a shop or the order not completed (BD003), another case's (BD001).
      if (isBreakdownFailure(out)) return { kind: "failed", error: `${KEY}: ${out.code}: ${out.message}` };
      return { kind: "succeeded", result: { breakdownId: out.id, status: out.status, version: out.version, closeReason: out.closeReason } };
    },
  };
}
