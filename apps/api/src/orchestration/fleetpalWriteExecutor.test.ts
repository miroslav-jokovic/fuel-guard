import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, FLEETPAL_ORDER_WRITE_ACTIONS, modeCeilingForRisk, needsDeskConfirm } from "@silvicom/shared";
import type { BreakdownForIssue, FleetpalIssueDeps, FleetpalWriteDeps, RepairOrderForFleetpal } from "../modules/fleetpal/index.js";
import { createSupabaseRecorder } from "../testing/supabaseRecorder.js";
import { fleetpalIssueExecutor, fleetpalWriteExecutors, opsExecutionOfFleetpalWrite } from "./fleetpalWriteExecutor.js";

/** RW-F1: the runner's words for a FleetPal write, and Shadow's read-only gate (D-ORC15, D-ORC38, D-ORC110). */

const ORG = "11111111-1111-1111-1111-111111111111";
const ID = "22222222-2222-4222-8222-222222222222";
const APPROVER = "77777777-7777-4777-8777-777777777777";

describe("a FleetPal write outcome in the runner's words", () => {
  it("maps each kind so that only a run that sent nothing reads as 'reached nobody'", () => {
    expect(opsExecutionOfFleetpalWrite({ kind: "done", ids: { workOrderId: "WO1" }, wrote: ["work_order"], approvedBy: APPROVER, approvedVersion: 4 })).toEqual({
      kind: "succeeded",
      // D-RW41 §4: the approver and the approved version travel on the result, never on the action.
      result: { workOrderId: "WO1", wrote: ["work_order"], approvedBy: APPROVER, approvedVersion: 4 },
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
  const deps = (status: RepairOrderForFleetpal["status"], connected = true, version = 4): FleetpalWriteDeps => ({
    admin: createSupabaseRecorder({ tables: { memberships: [{ role: "fleet_manager" }], org_role_permissions: [] } }).client,
    orders: {
      read: async (o, id) => (o === ORG && id === ID ? order(status) : null),
      readApproval: async (o, id) => (o === ORG && id === ID ? { approvedBy: APPROVER, version, recordedByRun: 0 } : null),
      recordFleetpalIds: async () => { throw new Error("Shadow must not record"); },
    },
    billFiles: { read: async () => null },
    writerFor: async () => (connected ? ({} as never) : null),
  });

  it("answers every order-written fleetpal.* action; create_issue is the breakdown case's own executor (D-RW55)", () => {
    expect(Object.keys(fleetpalWriteExecutors(deps("approved"))).sort()).toEqual([...FLEETPAL_ORDER_WRITE_ACTIONS].sort());
    expect(FLEETPAL_ORDER_WRITE_ACTIONS).not.toContain("fleetpal.create_issue");
  });

  it("Shadow's precheck asks the same gate and writes nothing", async () => {
    const call = (d: FleetpalWriteDeps) => fleetpalWriteExecutors(d)["fleetpal.open_work_order"].precheck!({ orgId: ORG, actionId: "shadow", idempotencyKey: "k", request: { repairWorkOrderId: ID, runId: ID, version: 4 } });
    expect(await call(deps("approved"))).toBeNull();
    expect(await call(deps("in_fleetpal"))).toBeNull();
    expect(await call(deps("awaiting_approval"))).toBe("order_not_approved: awaiting_approval");
    expect(await call(deps("approved", false))).toBe("fleetpal_not_connected");
    // The approval proof is asked in Shadow too (D-RW41): an order that moved since the plan would not be written.
    expect(await call(deps("approved", true, 5))).toMatch(/^stale_version/);
    const noRun = await fleetpalWriteExecutors(deps("approved"))["fleetpal.open_work_order"].precheck!({ orgId: ORG, actionId: "shadow", idempotencyKey: "k", request: { repairWorkOrderId: ID } });
    expect(noRun).toBe("bad_request");
  });
});

describe("fleetpal.open_work_order in the capability registry", () => {
  it("is declared money-risk and record-approved on Shop › Open work orders, so it never runs in act and the desk never confirms it (D-RW41)", () => {
    const a = ACTION_REGISTRY["fleetpal.open_work_order"]!;
    expect(a).toMatchObject({
      module: "fleetpal",
      risk: "money",
      approval: "record_approval",
      recordApproval: { permission: "maintenance.approve_work_orders", where: "Shop › Open work orders" },
      sectionRequired: "maintenance",
    });
    expect(modeCeilingForRisk(a.risk)).toBe("confirm");
    expect(needsDeskConfirm(a)).toBe(false);
  });

  it("takes the order, its run and the planned version — lane W's plan as it is sent — and nothing it could write from", () => {
    const input = ACTION_REGISTRY["fleetpal.open_work_order"]!.input;
    expect(input.safeParse({ repairWorkOrderId: ID, version: 4, runId: ID }).success).toBe(true);
    expect(input.safeParse({ repairWorkOrderId: ID, runId: ID, version: 4, amount: 10 }).success).toBe(false);
    expect(input.safeParse({ repairWorkOrderId: ID, runId: ID }).success).toBe(false);
    expect(input.safeParse({ repairWorkOrderId: ID }).success).toBe(false);
  });
});

describe("fleetpal.create_issue: the breakdown case's executor (D-RW55)", () => {
  const CASE = "55555555-5555-4555-8555-555555555555";
  const RUN = "66666666-6666-4666-8666-666666666666";
  const breakdown: BreakdownForIssue = {
    id: CASE,
    words: "Marker lamp out, left rear",
    componentFleetpalId: "cmpLamp",
    unit: { unitKind: "trailer", vehicleId: null, trailerId: ID },
    priority: "LOW",
    approvedBy: APPROVER,
    version: 3,
  };
  const deps = (over: Partial<BreakdownForIssue> = {}, connected = true): FleetpalIssueDeps => ({
    admin: createSupabaseRecorder({ tables: { memberships: [{ role: "fleet_manager" }], org_role_permissions: [] } }).client,
    breakdowns: {
      read: async (o, id) => (o === ORG && id === CASE ? { ...breakdown, ...over } : null),
      readApproval: async (o, id) => (o === ORG && id === CASE ? { recordedByRun: 0 } : null),
      record: async () => { throw new Error("Shadow must not record"); },
    },
    writerFor: async () => (connected ? ({} as never) : null),
  });
  const precheck = (d: FleetpalIssueDeps, request: Record<string, unknown> = { breakdownId: CASE, runId: RUN, version: 3 }) =>
    fleetpalIssueExecutor(d).precheck!({ orgId: ORG, actionId: "shadow", idempotencyKey: "k", request });

  it("Shadow's precheck asks the write's gate — the case, its approval proof, the connection — and writes nothing", async () => {
    expect(await precheck(deps())).toBeNull();
    expect(await precheck(deps({ approvedBy: null }))).toBe("case_not_approved: no approver recorded");
    expect(await precheck(deps({ version: 4 }))).toMatch(/^stale_version: planned at version 3, the case is at 4/);
    expect(await precheck(deps({}, false))).toBe("fleetpal_not_connected");
    expect(await precheck(deps(), { breakdownId: "77777777-7777-4777-8777-000000000000", runId: RUN, version: 3 })).toBe("case_not_found");
    expect(await precheck(deps(), { repairWorkOrderId: ID, runId: RUN, version: 3 })).toMatch(/^bad_request/);
  });

  it("is declared irreversible and record-approved on Shop › Open work orders, input { breakdownId, runId, version } only", () => {
    const a = ACTION_REGISTRY["fleetpal.create_issue"]!;
    expect(a).toMatchObject({
      module: "fleetpal",
      risk: "irreversible",
      approval: "record_approval",
      recordApproval: { permission: "maintenance.approve_work_orders", where: "Shop › Open work orders" },
      sectionRequired: "maintenance",
    });
    expect(modeCeilingForRisk(a.risk)).toBe("confirm");
    expect(needsDeskConfirm(a)).toBe(false);
    expect(a.input.safeParse({ breakdownId: CASE, runId: RUN, version: 3 }).success).toBe(true);
    expect(a.input.safeParse({ breakdownId: CASE, runId: RUN, version: 3, priority: "HIGH" }).success).toBe(false);
    expect(a.input.safeParse({ repairWorkOrderId: ID, runId: RUN, version: 3 }).success).toBe(false);
  });
});
