/**
 * `maintenance.attach_repair_bill` — the effect of the capability declared in shared
 * (repairWorkOrderAttachBillAction.ts, REPAIR-WORKER-PLAN D-RW53): a shop's bill put on an open 360 order through
 * `attachRepairBill`, the one door over 0737's `bill_attached` act.
 *
 * Nothing here reads a mode: the runner reads it before every action (ORC-K3), and Watch never calls an executor.
 *
 * ── OUTCOMES ───────────────────────────────────────────────────────────────────────────────────────
 * - The same bill already on the order → `succeeded`, `attached: false`: the retry of a call that landed.
 * - A refusal (another org's order, an order that carries a different bill, a bill on another open order, an order
 *   that takes no bill) → `failed`: nothing was written, and the same input fails the same way.
 * - A throw → `unknown`: the act may have landed (D-ORC15). A repeat is harmless — it finds the bill and answers
 *   `attached: false`.
 *
 * Here, in orchestration/, beside the draft executor: `maintenance -> ops` is not a module edge (`lint:boundaries`).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { attachRepairBillAction, type AttachRepairBillActionResult } from "@silvicom/shared";
import type { OpsActionExecutor } from "../modules/ops/index.js";
import { attachRepairBill, isRepairWorkOrderRefusal, precheckRepairBillAttach } from "../modules/maintenance/index.js";

const KEY = attachRepairBillAction.key;

/** The executor the runner registers under `maintenance.attach_repair_bill` (orchestration/opsRegistry.ts). */
export function attachRepairBillExecutor(admin: SupabaseClient): OpsActionExecutor {
  return {
    async execute({ orgId, idempotencyKey, request }) {
      const parsed = attachRepairBillAction.input.safeParse(request);
      if (!parsed.success) {
        return { kind: "failed", error: `${KEY}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` };
      }
      const { repairWorkOrderId, bill, runId } = parsed.data;
      let out: Awaited<ReturnType<typeof attachRepairBill>>;
      try {
        out = await attachRepairBill(admin, orgId, runId, repairWorkOrderId, bill);
      } catch (e) {
        return { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
      }
      if (isRepairWorkOrderRefusal(out)) return { kind: "failed", error: `${KEY}: ${out.code}: ${out.message}` };
      const result: AttachRepairBillActionResult = {
        repairWorkOrderId: out.id,
        attached: out.attached,
        status: out.status,
        version: out.version,
        idempotencyKey,
      };
      return { kind: "succeeded", result: { ...result } };
    },
    // Audit W#13: Shadow asks what the attach would do without writing — attached, already there, or the order sent
    // back for a second approval (Q-RW13) — or the refusal it would meet. A read error throws: `unchecked`.
    async precheck({ orgId, request }) {
      const parsed = attachRepairBillAction.input.safeParse(request);
      if (!parsed.success) return { wouldStop: "invalid_input", target: { outcome: "refused", repairWorkOrderId: null } };
      return precheckRepairBillAttach(admin, orgId, parsed.data.repairWorkOrderId, parsed.data.bill);
    },
  };
}
