import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, FLEETPAL_ORDER_WRITE_ACTIONS, modeCeilingForRisk, needsDeskConfirm } from "@silvicom/shared";
import type { BreakdownForIssue, FleetpalIssueDeps, FleetpalWriteDeps, RepairOrderForFleetpal } from "../modules/fleetpal/index.js";
import { createSupabaseRecorder } from "../testing/supabaseRecorder.js";
import { fleetpalIssueExecutor, fleetpalWriteExecutors, opsExecutionOfFleetpalWrite } from "./fleetpalWriteExecutor.js";
import { runFleetpalWrite } from "../modules/fleetpal/index.js";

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
  const TRUCK = "33333333-3333-4333-8333-333333333333";
  const full = (status: RepairOrderForFleetpal["status"], over: Partial<RepairOrderForFleetpal> = {}): RepairOrderForFleetpal => ({
    id: ID,
    status,
    unitKind: "truck",
    vehicleId: TRUCK,
    trailerId: null,
    workPlace: "vendor",
    vendorLocationId: "VL01",
    jobLines: [{ componentFleetpalId: "cmpBrake", description: "Replace brake chamber" }],
    bill: { invoiceNumber: "INV-1", invoiceDate: "2026-12-01", amount: 100, sha256: "a".repeat(64), documentSourceId: "44444444-4444-4444-8444-444444444444" },
    approvedAt: "2026-12-07T17:00:00Z",
    priority: "LOW",
    repairPriorityClass: "NON_SCHEDULED",
    startedAt: "2026-12-01T12:00:00Z",
    fleetpal: { workOrderId: null, purchaseOrderId: null, invoiceId: null, jobIds: {}, workOrderFromDraft: null },
    ...over,
  });
  const deps = (
    status: RepairOrderForFleetpal["status"],
    connected = true,
    version = 4,
    o: { order?: Partial<RepairOrderForFleetpal>; units?: string[]; shops?: string[]; file?: boolean } = {},
  ): FleetpalWriteDeps => ({
    admin: createSupabaseRecorder({
      tables: {
        memberships: [{ role: "fleet_manager" }],
        org_role_permissions: [],
        fleetpal_units: (o.units ?? ["UN01"]).map((fleetpal_id) => ({ fleetpal_id })),
        fleetpal_shops: (o.shops ?? ["SH01"]).map((fleetpal_id) => ({ fleetpal_id })),
      },
    }).client,
    orders: {
      read: async (org, id) => (org === ORG && id === ID ? full(status, o.order) : null),
      readApproval: async (org, id) => (org === ORG && id === ID ? { approvedBy: APPROVER, version, recordedByRun: 0 } : null),
      recordFleetpalIds: async () => { throw new Error("Shadow must not record"); },
      recordCompleted: async () => { throw new Error("Shadow must not record"); },
    },
    billFiles: { read: async () => (o.file === false ? null : { bytes: new Uint8Array([1]), filename: "f", contentType: "application/pdf" }) },
    writerFor: async () => (connected ? ({} as never) : null),
  });
  const REQ = { repairWorkOrderId: ID, runId: ID, version: 4 };
  const call = (d: FleetpalWriteDeps, request: Record<string, unknown> = REQ) =>
    fleetpalWriteExecutors(d)["fleetpal.open_work_order"].precheck!({ orgId: ORG, actionId: "shadow", idempotencyKey: "k", request });

  it("answers every order-written fleetpal.* action; create_issue is the breakdown case's own executor (D-RW55)", () => {
    expect(Object.keys(fleetpalWriteExecutors(deps("approved"))).sort()).toEqual([...FLEETPAL_ORDER_WRITE_ACTIONS].sort());
    expect(FLEETPAL_ORDER_WRITE_ACTIONS).not.toContain("fleetpal.create_issue");
    // F#10: the composite is the only order action; its six single writes are steps, not actions.
    expect([...FLEETPAL_ORDER_WRITE_ACTIONS]).toEqual(["fleetpal.open_work_order"]);
  });

  it("Shadow's precheck asks the same gate and writes nothing", async () => {
    expect(await call(deps("approved"))).toBeNull();
    expect(await call(deps("in_fleetpal"))).toBeNull();
    expect(await call(deps("awaiting_approval"))).toBe("order_not_approved: awaiting_approval");
    expect(await call(deps("approved", false))).toBe("fleetpal_not_connected");
    // The approval proof is asked in Shadow too (D-RW41): an order that moved since the plan would not be written.
    expect(await call(deps("approved", true, 5))).toMatch(/^stale_version/);
    expect(await call(deps("approved"), { repairWorkOrderId: ID })).toMatch(/^bad_request/);
  });

  // Audit 2026-12-09 F#3: before, Shadow asked only status, approval and key, and counted would_act where `on` refused.
  it.each([
    ["a missing priority", { order: { priority: null } }, "order_missing_priority"],
    ["a store repair without its store", { order: { vendorLocationId: null } }, "order_missing_vendor_location"],
    ["a unit FleetPal does not hold", { units: [] }, "unit_not_in_fleetpal"],
    ["two FleetPal units for one truck", { units: ["UN01", "UN02"] }, "unit_ambiguous: 2 active FleetPal units match this truck"],
    ["not exactly one shop", { shops: [] }, "shop_ambiguous: 0 FleetPal shops"],
    ["a job line without its component", { order: { jobLines: [{ componentFleetpalId: null, description: "Brakes" }] } }, "job_line_component_missing: line 1"],
    ["a bill on an own-shop order", { order: { workPlace: "own_shop" as const, vendorLocationId: null } }, "bill_on_own_shop_order: a vendor bill needs a vendor work order"],
    ["a bill whose file is gone", { file: false }, "bill_file_missing"],
  ] as const)("Shadow refuses %s exactly as the write does, before FleetPal", async (_what, o, reason) => {
    const d = deps("approved", true, 4, o as Parameters<typeof deps>[3]);
    expect(await call(d)).toBe(reason);
    expect(await runFleetpalWrite(d, "fleetpal.open_work_order", { orgId: ORG, request: REQ })).toEqual({ kind: "refused", reason });
  });

  it("an outage in 360's data is not a refusal: the precheck throws, and the runner records Shadow unchecked (F#4)", async () => {
    const d = deps("approved");
    const down: FleetpalWriteDeps = { ...d, orders: { ...d.orders, read: async () => { throw new Error("statement timeout"); } } };
    await expect(call(down)).rejects.toThrow(/^360_read_failed: repair work order: statement timeout/);
  });

  it("asks only what is still to write: a recorded work order needs no unit, shop or order fields again", async () => {
    const d = deps("in_fleetpal", true, 4, { units: [], shops: [], order: { priority: null, fleetpal: { workOrderId: "WO1", purchaseOrderId: null, invoiceId: null, jobIds: { "0": "J1" }, workOrderFromDraft: null } } });
    expect(await call(d)).toBeNull();
  });

  // D-RW52: an order drafted with the office's work order records that id at draft, so the branch above would skip
  // the unit — but the write still reads it to check the office's work order is on this order's unit.
  const office = (wo: string | null) => ({ fleetpal: { workOrderId: wo, purchaseOrderId: null, invoiceId: null, jobIds: {}, workOrderFromDraft: "WOOFFICE" } });
  it.each([
    ["an office work order whose unit 360 cannot match", { units: [], order: office("WOOFFICE") }, "unit_not_in_fleetpal"],
    ["an order recording another work order than its draft named", { order: office("WOOTHER") }, "office_work_order_mismatch: the order records WOOTHER, the draft named WOOFFICE"],
  ] as const)("Shadow refuses %s exactly as the write does, before FleetPal (D-RW52)", async (_what, o, reason) => {
    const d = deps("approved", true, 4, o as Parameters<typeof deps>[3]);
    expect(await call(d)).toBe(reason);
    expect(await runFleetpalWrite(d, "fleetpal.open_work_order", { orgId: ORG, request: REQ })).toEqual({ kind: "refused", reason });
  });

  it("an office work order needs no shop and no order fields: nothing is created on it (D-RW52)", async () => {
    expect(await call(deps("approved", true, 4, { shops: [], order: { priority: null, ...office("WOOFFICE") } }))).toBeNull();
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
    name: "Marker lamp out, left rear",
    description: "",
    componentFleetpalId: "cmpLamp",
    unit: { unitKind: "trailer", vehicleId: null, trailerId: ID },
    priority: "LOW",
    approvedBy: APPROVER,
    version: 3,
  };
  const deps = (over: Partial<BreakdownForIssue> = {}, connected = true, units: string[] = ["UN07"]): FleetpalIssueDeps => ({
    admin: createSupabaseRecorder({
      tables: { memberships: [{ role: "fleet_manager" }], org_role_permissions: [], fleetpal_units: units.map((fleetpal_id) => ({ fleetpal_id })) },
    }).client,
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

  it("Shadow refuses a case the write would refuse: no name, no component, no priority, no single FleetPal unit (F#3)", async () => {
    expect(await precheck(deps({ name: "  " }))).toBe("case_missing_name");
    expect(await precheck(deps({ componentFleetpalId: null }))).toBe("case_missing_component");
    expect(await precheck(deps({ priority: null }))).toBe("case_missing_priority");
    expect(await precheck(deps({}, true, []))).toBe("unit_not_in_fleetpal");
    expect(await precheck(deps({}, true, ["UN07", "UN08"]))).toBe("unit_ambiguous: 2 active FleetPal units match this trailer");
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
