import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, FLEETPAL_WRITE_ACTIONS, modeCeilingForRisk } from "@silvicom/shared";
import type { FleetpalWriteDeps, RepairOrderForFleetpal } from "../modules/fleetpal/index.js";
import { createSupabaseRecorder } from "../testing/supabaseRecorder.js";
import { fleetpalWriteExecutors, opsExecutionOfFleetpalWrite } from "./fleetpalWriteExecutor.js";

/** RW-F1: the runner's words for a FleetPal write, and Shadow's read-only gate (D-ORC15, D-ORC38, D-ORC110). */

const ORG = "11111111-1111-1111-1111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";

describe("a FleetPal write outcome in the runner's words", () => {
  it("maps each kind so that only a run that sent nothing reads as 'reached nobody'", () => {
    expect(opsExecutionOfFleetpalWrite({ kind: "done", ids: { workOrderId: "WO1" }, wrote: ["work_order"] })).toEqual({
      kind: "succeeded",
      result: { workOrderId: "WO1", wrote: ["work_order"] },
    });
    expect(opsExecutionOfFleetpalWrite({ kind: "refused", reason: "order_not_approved: draft" })).toEqual({ kind: "failed", error: "order_not_approved: draft" });
    expect(opsExecutionOfFleetpalWrite({ kind: "retry_later", until: "2026-12-07T18:05:00Z", reason: "fleetpal_unreachable" })).toEqual({
      kind: "deferred",
      until: "2026-12-07T18:05:00Z",
      reason: "fleetpal_unreachable",
    });
    expect(opsExecutionOfFleetpalWrite({ kind: "unconfirmed", detail: "fleetpal_write_unconfirmed: socket hang up", wrote: ["work_order"] })).toEqual({
      kind: "unknown",
      error: "fleetpal_write_unconfirmed: socket hang up",
    });
  });
});

describe("the executors", () => {
  const order = (status: RepairOrderForFleetpal["status"]) => ({ id: ID, status }) as RepairOrderForFleetpal;
  const deps = (status: RepairOrderForFleetpal["status"], connected = true): FleetpalWriteDeps => ({
    admin: createSupabaseRecorder().client,
    orders: { read: async (o, id) => (o === ORG && id === ID ? order(status) : null), recordFleetpalIds: async () => { throw new Error("Shadow must not record"); } },
    billFiles: { read: async () => null },
    writerFor: async () => (connected ? ({} as never) : null),
  });

  it("answers every fleetpal.* action the contract names", () => {
    expect(Object.keys(fleetpalWriteExecutors(deps("approved"))).sort()).toEqual([...FLEETPAL_WRITE_ACTIONS].sort());
  });

  it("Shadow's precheck asks the same gate and writes nothing", async () => {
    const call = (d: FleetpalWriteDeps) => fleetpalWriteExecutors(d)["fleetpal.open_work_order"].precheck!({ orgId: ORG, actionId: "shadow", idempotencyKey: "k", request: { repairWorkOrderId: ID, runId: ID } });
    expect(await call(deps("approved"))).toBeNull();
    expect(await call(deps("in_fleetpal"))).toBeNull();
    expect(await call(deps("awaiting_approval"))).toBe("order_not_approved: awaiting_approval");
    expect(await call(deps("approved", false))).toBe("fleetpal_not_connected");
    const noRun = await fleetpalWriteExecutors(deps("approved"))["fleetpal.open_work_order"].precheck!({ orgId: ORG, actionId: "shadow", idempotencyKey: "k", request: { repairWorkOrderId: ID } });
    expect(noRun).toBe("bad_request");
  });
});

describe("fleetpal.open_work_order in the capability registry", () => {
  it("is declared money-risk, so it can never run in act and names who approves it", () => {
    const a = ACTION_REGISTRY["fleetpal.open_work_order"]!;
    expect(a).toMatchObject({ module: "fleetpal", risk: "money", approval: "user_confirm", sectionRequired: "maintenance" });
    expect(modeCeilingForRisk(a.risk)).toBe("confirm");
  });

  it("takes the order and its run, and nothing it could write from", () => {
    const input = ACTION_REGISTRY["fleetpal.open_work_order"]!.input;
    expect(input.safeParse({ repairWorkOrderId: ID, runId: ID }).success).toBe(true);
    expect(input.safeParse({ repairWorkOrderId: ID, runId: ID, amount: 10 }).success).toBe(false);
    expect(input.safeParse({ repairWorkOrderId: ID }).success).toBe(false);
  });
});
