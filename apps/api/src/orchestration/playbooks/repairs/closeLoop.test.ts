import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, closeBreakdownOnCompletionAction, REPAIRS_CASE_NOT_FOUND, repairsPlaybook, type RepairsRunFacts } from "@silvicom/shared";
import type { OpsRunRow } from "../../../modules/ops/index.js";
import { createSupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeBreakdownOnCompletionExecutor, REPAIRS_CLOSE_ON_COMPLETION_STEP, repairsClosePlan } from "./closeLoop.js";

// RW-R5 slice 1 (orders-v 15/18): a 360 order drafted for the case completed → the code rule closes it repaired_in_shop.
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const CASE = "33333333-4444-4555-8666-777777777777";
const RUN = "44444444-5555-4666-8777-888888888888";
const ORDER = "88888888-9999-4aaa-8bbb-cccccccccccc";
const run = { id: RUN, org_id: ORG, subject_id: CASE } as OpsRunRow;
const facts = (over: Partial<RepairsRunFacts["case"]> = {}): RepairsRunFacts => ({
  case: { ...REPAIRS_CASE_NOT_FOUND, found: true, status: "driver_sent", unitKind: "truck", version: 6, completedOrderId: ORDER, ...over },
  desk: null,
  research: null,
});

describe("roadrepair.close_on_completion (RW-R5 slice 1)", () => {
  it("is reversible with no approval of its own (the order's approval is what it rests on), and on the playbook", () => {
    expect(ACTION_REGISTRY[closeBreakdownOnCompletionAction.key]).toMatchObject({ risk: "reversible", approval: "none" });
    expect(repairsPlaybook.actions).toContain(closeBreakdownOnCompletionAction.key);
  });

  it("plans the close at the case's version for the run, naming the completed order", () => {
    const p = repairsClosePlan(facts(), run)!;
    expect(p).toEqual({ stepKey: REPAIRS_CLOSE_ON_COMPLETION_STEP, capability: closeBreakdownOnCompletionAction.key, driverId: null,
      request: { breakdownId: CASE, version: 6, runId: RUN, repairWorkOrderId: ORDER } });
    expect(closeBreakdownOnCompletionAction.input.safeParse(p.request).success).toBe(true);
  });

  it("⚠ no completed order, or no version, plans nothing (the caller hands off)", () => {
    expect(repairsClosePlan(facts({ completedOrderId: null }), run)).toBeNull();
    expect(repairsClosePlan(facts({ version: null }), run)).toBeNull();
  });

  it("closes through 0774's door as policy:repairs for the run, at the version", async () => {
    const rec = createSupabaseRecorder({ rpc: { close_breakdown_on_completed_order_as_policy: { id: CASE, status: "closed", version: 7, closeReason: "repaired_in_shop" } } });
    const request = { breakdownId: CASE, version: 6, runId: RUN, repairWorkOrderId: ORDER };
    expect(await closeBreakdownOnCompletionExecutor(rec.client).execute({ orgId: ORG, request } as never)).toEqual({ kind: "succeeded", result: { breakdownId: CASE, status: "closed", version: 7, closeReason: "repaired_in_shop" } });
    expect(rec.rpcs()).toEqual([{ fn: "close_breakdown_on_completed_order_as_policy", args: { p_org: ORG, p_policy: "policy:repairs", p_run: RUN, p_id: CASE, p_version: 6, p_repair_work_order: ORDER } }]);
  });

  it("⚠ a refusal (another case's order: BD001) fails having written nothing; a fault is unknown; an input off the contract writes nothing", async () => {
    const request = { breakdownId: CASE, version: 6, runId: RUN, repairWorkOrderId: ORDER };
    const refused = createSupabaseRecorder({ rpc: { close_breakdown_on_completed_order_as_policy: { error: { code: "BD001", message: "not this case's" } } } });
    expect(await closeBreakdownOnCompletionExecutor(refused.client).execute({ orgId: ORG, request } as never)).toMatchObject({ kind: "failed" });
    const fault = createSupabaseRecorder({ rpc: { close_breakdown_on_completed_order_as_policy: { error: { code: "57014", message: "statement timeout" } } } });
    expect(await closeBreakdownOnCompletionExecutor(fault.client).execute({ orgId: ORG, request } as never)).toMatchObject({ kind: "unknown" });
    const off = createSupabaseRecorder({ rpc: {} });
    expect(await closeBreakdownOnCompletionExecutor(off.client).execute({ orgId: ORG, request: { ...request, repairWorkOrderId: "x" } } as never)).toMatchObject({ kind: "failed" });
    expect(off.rpcs()).toEqual([]);
  });
});
