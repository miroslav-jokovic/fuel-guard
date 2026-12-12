// RW-R4 (REPAIR-WORKER-PLAN D-RW75–D-RW77; MAIN's board orders-v 10 and 12): the road worker's `shop_now` — choose a
// shop from repair search's list, and draft the 360 work order there for a person to price, submit and approve.
//   • `roadrepair.choose_shop`: the case moves `open → shop_chosen` (0772's policy door; the executor is here);
//   • `maintenance.draft_repair_work_order`: lane W's capability and executor (D-RW50), planned here from the case.
// The driver is NOT sent here: only after a person approves the order (D-RW24, D-RW78), on the run that approval
// starts. Then the worker hands the case to a person (`followups.open_case`) and decides `escalate` "shop_now: …".
//
// ── ONLY A SHOP ON THE LIST, ONLY ONE WITH A FLEETPAL STORE (D-RW16, D-RW77) ─────────────────────────────────
// Both tools accept only a shop `pickableShops` offers this turn: on repair search's list, ours, with a FleetPal
// store, and none while FleetPal's repair codes are unreadable (audit Q5). Any other shop id — or no research, or no
// case version to lock at — plans the hand-off to a person instead, never a guess.
//
// ── NEVER A FIGURE (D-RW75) ──────────────────────────────────────────────────────────────────────────────────
// The draft is `submit: false`, with no estimate and no amounts: the person who calls the shop learns the price and
// enters it, then submits. A line's component is one FleetPal listed for this case (`fleetpal_components`), else
// null — a draft may hold a missing component (D-RW10); submitting needs it, and the person picks it. The worker
// proposes `EMERGENCY` as the repair class (D-RW33: a breakdown proposes it; the approver confirms).
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { chooseBreakdownShopAction, draftRepairWorkOrderAction, pickableShops, REPAIRS_POLICY, REPAIRS_SEND_DRIVER_STEP, sendBreakdownDriverAction, type RepairsRunFacts } from "@silvicom/shared";
import type { OpsActionExecutor, OpsPlannedAction, OpsRunRow, OpsWorkerActionTool } from "../../../modules/ops/index.js";
import { chooseBreakdownShopAsPolicy, isBreakdownFailure, sendBreakdownDriverAsPolicy } from "../../../modules/roadrepair/index.js";
import { offeredComponents } from "./proposeIssue.js";
import { repairsHandOff } from "./runtime.js";

export const REPAIRS_CHOOSE_SHOP_STEP = "w_choose_shop";
export const REPAIRS_DRAFT_STEP = "w_draft_work_order";
// The send step's key is shared: the Shadow report counts it (D-RW82, `repairsShadowChoice`).
export { REPAIRS_SEND_DRIVER_STEP };
/** Job lines a worker drafts: the case's problem, in a few lines a person then edits. */
const DRAFT_LINES_MAX = 5;

/** The pickable shop the model named, or null (header). */
function pickedShop(f: RepairsRunFacts, shopId: unknown) {
  return pickableShops(f.research?.shops).find((s) => s.shopId === shopId) ?? null;
}

export const repairsChooseShopTool: OpsWorkerActionTool<RepairsRunFacts> = {
  key: chooseBreakdownShopAction.key,
  description:
    "Only when you decide \"shop_now\": choose the shop the unit goes to. `shopId` MUST be one nearby_shops says can be picked; `why` is one plain sentence a person reads on the case. Then call maintenance.draft_repair_work_order for the same shop, then followups.open_case. Once per turn.",
  input: z.object({ shopId: z.string().min(1), why: z.string().max(400) }).strict() as z.ZodType<Record<string, unknown>>,
  plan(input, f: RepairsRunFacts, run: OpsRunRow): OpsPlannedAction {
    const shop = pickedShop(f, input.shopId);
    const version = f.case.version ?? null;
    if (!shop?.shopId || version === null || !run.subject_id) return repairsHandOff(f, run);
    return {
      stepKey: REPAIRS_CHOOSE_SHOP_STEP,
      capability: chooseBreakdownShopAction.key,
      request: { breakdownId: run.subject_id, version, runId: run.id, shopId: shop.shopId, why: String(input.why).trim() || null },
      driverId: null,
    };
  },
};

export const repairsDraftWorkOrderTool: OpsWorkerActionTool<RepairsRunFacts> = {
  key: draftRepairWorkOrderAction.key,
  description:
    "Only when you decide \"shop_now\", after roadrepair.choose_shop: draft the 360 work order at the same shop, for a person to price, submit and approve. `lines` (1–5) say what needs repair in plain words; a line's `component` is one id fleetpal_components listed, or null when none fits — never invent one. Write no price or figure: the person who calls the shop enters the estimate.",
  input: z
    .object({
      shopId: z.string().min(1),
      lines: z.array(z.object({ description: z.string().min(1).max(500), component: z.string().max(100).nullable() }).strict()).min(1).max(DRAFT_LINES_MAX),
    })
    .strict() as z.ZodType<Record<string, unknown>>,
  plan(input, f: RepairsRunFacts, run: OpsRunRow): OpsPlannedAction {
    const shop = pickedShop(f, input.shopId);
    const unit = f.research?.unit;
    if (!shop?.fleetpalLocationId || !unit || !run.subject_id) return repairsHandOff(f, run);
    const offered = offeredComponents(f);
    const lines = (input.lines as Array<{ description: string; component: string | null }>).map((l) => ({
      // A component FleetPal did not list this turn is dropped to null, never kept: the person picks it (header).
      componentFleetpalId: l.component && offered.has(l.component) ? l.component : null,
      description: l.description.trim(),
      amount: null,
    }));
    return {
      stepKey: REPAIRS_DRAFT_STEP,
      capability: draftRepairWorkOrderAction.key,
      request: {
        unit: { kind: unit.kind, id: unit.id }, workPlace: "vendor", fleetpalVendorLocationId: shop.fleetpalLocationId,
        jobLines: lines, estimate: null, source: "case", breakdownId: run.subject_id, bill: null,
        priority: null, repairPriorityClass: "EMERGENCY", started: null, fleetpalWorkOrderId: null, fleetpalPurchaseOrderId: null,
        submit: false, runId: run.id,
      },
      driverId: null,
    };
  },
};

/** The executor the runner registers under `roadrepair.choose_shop` (MAIN's line in `opsRegistry.ts`). */
export function chooseBreakdownShopExecutor(admin: SupabaseClient): OpsActionExecutor {
  const KEY = chooseBreakdownShopAction.key;
  return {
    async execute({ orgId, request }) {
      const parsed = chooseBreakdownShopAction.input.safeParse(request);
      if (!parsed.success) return { kind: "failed", error: `${KEY}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` };
      const r = parsed.data;
      let out: Awaited<ReturnType<typeof chooseBreakdownShopAsPolicy>>;
      try {
        out = await chooseBreakdownShopAsPolicy(admin, orgId, REPAIRS_POLICY, r.runId, r.breakdownId, r.version, r.shopId, r.why);
      } catch (e) {
        // The choice may have landed before the error: `unknown` is recorded unverified and never repeated (D-ORC15);
        // a repeat would be refused anyway (0772: a chosen case is not open, BD003).
        return { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
      }
      // A refusal — the case moved on (BD002), a person is choosing or the shop is blocked (BD003), no FleetPal store
      // (BD004) — wrote nothing, and the same input is refused again.
      if (isBreakdownFailure(out)) return { kind: "failed", error: `${KEY}: ${out.code}: ${out.message}` };
      return { kind: "succeeded", result: { breakdownId: out.id, status: out.status, version: out.version } };
    },
  };
}

/**
 * RW-R4 (D-RW78): after a person approved the order at the chosen shop, the worker messages the driver (`{shop}`) and
 * then records it here. Planned only on a `shop_chosen` case that carries an approved order and a version to lock at;
 * anything else is the hand-off. 0772 checks the approval itself, so a stale fact is refused, never acted on.
 */
export const repairsSendDriverTool: OpsWorkerActionTool<RepairsRunFacts> = {
  key: sendBreakdownDriverAction.key,
  description:
    "Only on a case whose work order a person approved (the_case says so): record that the driver was sent to the chosen shop. Call it ONLY after messaging.notify_driver went out; if the message was held, do not record it — hand the case to a person. Takes nothing. Once per turn.",
  input: z.object({}).strict() as z.ZodType<Record<string, unknown>>,
  plan(_input, f: RepairsRunFacts, run: OpsRunRow): OpsPlannedAction {
    const version = f.case.version ?? null;
    if (f.case.status !== "shop_chosen" || !f.case.approvedOrderId || version === null || !run.subject_id) return repairsHandOff(f, run);
    return { stepKey: REPAIRS_SEND_DRIVER_STEP, capability: sendBreakdownDriverAction.key, request: { breakdownId: run.subject_id, version, runId: run.id }, driverId: null };
  },
};

/** The executor the runner registers under `roadrepair.send_driver`. */
export function sendBreakdownDriverExecutor(admin: SupabaseClient): OpsActionExecutor {
  const KEY = sendBreakdownDriverAction.key;
  return {
    async execute({ orgId, request }) {
      const parsed = sendBreakdownDriverAction.input.safeParse(request);
      if (!parsed.success) return { kind: "failed", error: `${KEY}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` };
      const r = parsed.data;
      let out: Awaited<ReturnType<typeof sendBreakdownDriverAsPolicy>>;
      try {
        out = await sendBreakdownDriverAsPolicy(admin, orgId, REPAIRS_POLICY, r.runId, r.breakdownId, r.version);
      } catch (e) {
        // May have landed before the error: `unknown`, never repeated (D-ORC15); a repeat is refused anyway (BD003).
        return { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
      }
      // A refusal — moved on (BD002), not shop_chosen or no approved order at the chosen store (BD003) — wrote nothing.
      if (isBreakdownFailure(out)) return { kind: "failed", error: `${KEY}: ${out.code}: ${out.message}` };
      return { kind: "succeeded", result: { breakdownId: out.id, status: out.status, version: out.version, repairWorkOrderId: out.repairWorkOrderId } };
    },
  };
}
