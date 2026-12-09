/**
 * `maintenance.draft_repair_work_order` — the effect of the capability declared in shared
 * (repairWorkOrderDraftAction.ts, REPAIR-WORKER-PLAN D-RW50): a worker's 360 repair work order, drafted through
 * `draftRepairWorkOrder`, the one door over 0737's `draft_repair_work_order`.
 *
 * ── WATCH NEVER DRAFTS ─────────────────────────────────────────────────────────────────────────────
 * Nothing here reads a mode. The runner reads it before every action (ORC-K3): Watch records `would_act` and never
 * calls an executor. A copy of the mode rule here would be the shortcut D-ORC40 rejected for `followups.open_case`.
 *
 * ── ONE ORDER PER BILL AND PER CASE ────────────────────────────────────────────────────────────────
 * A second draft for the same bill (0737's unique index) or the same breakdown case (`draftRepairWorkOrder`'s
 * check) writes nothing and answers the live order with `created: false`. That is a success, not a failure: the
 * order the playbook wanted exists, and a red run would hand a person a "fault" that is the dedupe working. The
 * playbook reads `created` to decide what follows (a bill for a case's order is attached, not drafted again).
 *
 * ── WHO IT ACTS AS ─────────────────────────────────────────────────────────────────────────────────
 * The run named in the request (`runId`): 0737 records it as the drafter and refuses a run of another org (RW001).
 * Approval is `none` (D-RW50) — the draft itself waits for `maintenance.approve_work_orders`.
 *
 * Every query is org-scoped: `draftRepairWorkOrder` filters `org_id` and passes it as `p_org`.
 *
 * Here, in orchestration/, beside `notifyDriverExecutor.ts`, because it composes maintenance's door with the
 * runner's executor type: `maintenance -> ops` is not a module edge (`lint:boundaries`), and this file needs no
 * more of maintenance than its index exports.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { draftRepairWorkOrderAction, type DraftRepairWorkOrderActionResult } from "@silvicom/shared";
import type { OpsActionExecutor } from "../modules/ops/index.js";
import { draftRepairWorkOrder, isRepairWorkOrderRefusal, precheckRepairDraft } from "../modules/maintenance/index.js";

const KEY = draftRepairWorkOrderAction.key;

/** The executor the runner registers under `maintenance.draft_repair_work_order` (orchestration/opsRegistry.ts). */
export function draftRepairWorkOrderExecutor(admin: SupabaseClient): OpsActionExecutor {
  return {
    async execute({ orgId, idempotencyKey, request }) {
      const parsed = draftRepairWorkOrderAction.input.safeParse(request);
      if (!parsed.success) {
        return { kind: "failed", error: `${KEY}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` };
      }
      const { runId, ...draft } = parsed.data;
      let out: Awaited<ReturnType<typeof draftRepairWorkOrder>>;
      try {
        out = await draftRepairWorkOrder(admin, orgId, { runId }, draft);
      } catch (e) {
        // The insert may have landed before the error: `unknown` is recorded unverified and never repeated (D-ORC15).
        // A repeat would be harmless anyway — the same bill or case lands on the order this call made.
        return { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
      }
      // A refusal (a unit or store not this org's, an incomplete order asked to be submitted) is the playbook's input
      // being wrong: nothing was written, and retrying the same input fails the same way.
      if (isRepairWorkOrderRefusal(out)) return { kind: "failed", error: `${KEY}: ${out.code}: ${out.message}` };
      const result: DraftRepairWorkOrderActionResult = {
        repairWorkOrderId: out.id,
        created: out.created,
        status: out.status,
        version: out.version,
        idempotencyKey,
      };
      return { kind: "succeeded", result: { ...result } };
    },
    // Audit W#13: Shadow asks the door's own rules without writing — where the draft would land (a new order, or a
    // case's or bill's live one) or the refusal it would meet. A read error throws: the runner records `unchecked`.
    async precheck({ orgId, request }) {
      const parsed = draftRepairWorkOrderAction.input.safeParse(request);
      if (!parsed.success) return { wouldStop: "invalid_input", target: { outcome: "refused", repairWorkOrderId: null } };
      const { runId: _runId, ...draft } = parsed.data;
      return precheckRepairDraft(admin, orgId, draft);
    },
  };
}
