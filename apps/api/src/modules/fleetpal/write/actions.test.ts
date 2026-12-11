import { describe, expect, it } from "vitest";
import { fleetpalJobMarker, fleetpalWorkOrderMarker } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { FleetpalClient } from "../client.js";
import { runFleetpalWrite, writerOfClient, type FleetpalWriteDeps } from "./actions.js";
import { fakeFleetpal, type FakeFleetpal, type Fault } from "./fakeFleetpal.js";
import type { FleetpalIdsToRecord, RepairOrderForFleetpal } from "./ports.js";
import { billFileName } from "./steps.js";

/**
 * RW-F1 (REPAIR-WORKER-PLAN D-RW8, D-RW24): the FleetPal writes against an in-memory FleetPal, through the real
 * client. The brief's three proofs are the `describe` blocks marked ⚠; the rest pins the gate and the outcomes.
 */

const ORG = "11111111-1111-1111-1111-111111111111";
const ORDER_ID = "22222222-2222-4222-8222-222222222222";
const TRUCK = "33333333-3333-4333-8333-333333333333";
const RUN = "66666666-6666-4666-8666-666666666666";
const SHA = "a".repeat(64);
const APPROVER = "77777777-7777-4777-8777-777777777777";
/** The order's version when the run planned the action — `orderStore`'s starting version (lane W's plan, D-RW32). */
const PLANNED = 4;

const approvedBillOrder = (over: Partial<RepairOrderForFleetpal> = {}): RepairOrderForFleetpal => ({
  id: ORDER_ID,
  status: "approved",
  unitKind: "truck",
  vehicleId: TRUCK,
  trailerId: null,
  workPlace: "vendor",
  vendorLocationId: "VL01",
  jobLines: [
    { componentFleetpalId: "cmpBrake", description: "Replace brake chamber" },
    { componentFleetpalId: "cmpTire", description: "Mount and balance steer tire" },
  ],
  bill: { invoiceNumber: "INV-7781", invoiceDate: "2026-12-01", amount: 612.4, sha256: SHA, documentSourceId: "44444444-4444-4444-8444-444444444444" },
  approvedAt: "2026-12-07T17:00:00Z",
  priority: "LOW",
  repairPriorityClass: "NON_SCHEDULED",
  startedAt: "2026-12-01T12:00:00Z",
  fleetpal: { workOrderId: null, purchaseOrderId: null, invoiceId: null, jobIds: {}, workOrderFromDraft: null },
  ...over,
});

/**
 * Lane W's `recordFleetpalIds` (RW-W2) as it behaves: it reads the version itself, records as the run, answers
 * `{id, status, version}`, and REFUSES (does not throw) a different id already recorded — 0737's RW006.
 */
function orderStore(initial: RepairOrderForFleetpal) {
  let order = structuredClone(initial);
  let version = 4;
  const recorded: Array<{ orgId: string; runId: string; ids: FleetpalIdsToRecord }> = [];
  /** Lane W's `recordRepairOrderCompleted` calls, as 0737 answers them (F#5). */
  const completions: Array<{ orgId: string; runId: string; completed: boolean }> = [];
  const reads: string[] = [];
  /** 0737's raw `approved_by` (the DTO names them only) — a test moves it or the version to break the proof. */
  const approval = { approvedBy: APPROVER as string | null, bump: 0 };
  return {
    get order() {
      return order;
    },
    recorded,
    completions,
    reads,
    approval,
    port: {
      // Lane W's approval reader as 0737 behaves: every act raises the version by one, and the run's own
      // `fleetpal_recorded` events are counted by its run id.
      readApproval: async (orgId: string, id: string, runId: string) => {
        reads.push(orgId);
        if (orgId !== ORG || id !== order.id) return null;
        return { approvedBy: approval.approvedBy, version: version + approval.bump, recordedByRun: recorded.filter((r) => r.runId === runId).length };
      },
      read: async (orgId: string, id: string) => {
        reads.push(orgId);
        return orgId === ORG && id === order.id ? structuredClone(order) : null;
      },
      recordFleetpalIds: async (orgId: string, runId: string, id: string, ids: FleetpalIdsToRecord) => {
        if (orgId !== ORG || id !== order.id) return { refused: true as const, code: "not_found", message: "Work order not found" };
        const f = order.fleetpal;
        for (const [k, cur] of [["workOrderId", f.workOrderId], ["purchaseOrderId", f.purchaseOrderId], ["invoiceId", f.invoiceId]] as const) {
          if (ids[k] && cur && cur !== ids[k]) return { refused: true as const, code: "fleetpal_conflict", message: `already records a different ${k}` };
        }
        recorded.push({ orgId, runId, ids });
        version += 1;
        const jobs = Object.fromEntries(Object.entries(ids.jobIds ?? {}).map(([k, v]) => [String(k), v]));
        order = {
          ...order,
          status: order.status === "approved" && (f.workOrderId ?? ids.workOrderId) ? "in_fleetpal" : order.status,
          fleetpal: {
            workOrderId: f.workOrderId ?? ids.workOrderId ?? null,
            purchaseOrderId: f.purchaseOrderId ?? ids.purchaseOrderId ?? null,
            invoiceId: f.invoiceId ?? ids.invoiceId ?? null,
            jobIds: { ...f.jobIds, ...jobs },
            workOrderFromDraft: f.workOrderFromDraft,
          },
        };
        return { id, status: order.status, version };
      },
      // 0737's `completed` act: only from `in_fleetpal`; an order already `completed` answers as it is (no write).
      recordCompleted: async (orgId: string, runId: string, id: string) => {
        if (orgId !== ORG || id !== order.id) return { refused: true as const, code: "not_found", message: "Work order not found" };
        if (order.status === "completed") {
          completions.push({ orgId, runId, completed: false });
          return { version, completed: false };
        }
        if (order.status !== "in_fleetpal") return { refused: true as const, code: "not_allowed", message: `cannot complete from ${order.status}` };
        version += 1;
        order = { ...order, status: "completed" };
        completions.push({ orgId, runId, completed: true });
        return { version, completed: true };
      },
    },
  };
}

function setup(
  opts: {
    order?: RepairOrderForFleetpal;
    faults?: Fault[];
    raisesPurchaseOrder?: boolean;
    units?: string[];
    shops?: string[];
    approverRole?: string;
    /** A 360 table whose read fails (F#4): the database did not answer. */
    failing?: "fleetpal_units" | "memberships";
    grants?: Array<{ role: string; permission: string; allowed: boolean }>;
  } = {},
) {
  const fp = fakeFleetpal({ faults: opts.faults, raisesPurchaseOrder: opts.raisesPurchaseOrder });
  const store = orderStore(opts.order ?? approvedBillOrder());
  const rec = createSupabaseRecorder({
    tables: {
      fleetpal_units: (q) =>
        opts.failing === "fleetpal_units"
          ? { error: { message: "connection reset" } }
          : q.filters().some((f) => f.col === "vehicle_id" && f.val === TRUCK) ? (opts.units ?? ["UN01"]).map((fleetpal_id) => ({ fleetpal_id })) : [],
      fleetpal_shops: (opts.shops ?? ["SH01"]).map((fleetpal_id) => ({ fleetpal_id })),
      // The approver's role here, and the org's switches (none = the shipped default: maintenance managers hold it).
      memberships: (q) => (opts.failing === "memberships" ? { error: { message: "connection reset" } } : q.filters().some((f) => f.col === "user_id" && f.val === APPROVER) ? [{ role: opts.approverRole ?? "fleet_manager" }] : []),
      org_role_permissions: opts.grants ?? [],
    },
  });
  const deps: FleetpalWriteDeps = {
    admin: rec.client,
    orders: store.port,
    billFiles: { read: async (orgId) => (orgId === ORG ? { bytes: new Uint8Array([37, 80, 68, 70]), filename: "scan.pdf", contentType: "application/pdf" } : null) },
    writerFor: async (orgId) => (orgId === ORG ? fp.writer : null),
    now: () => new Date("2026-12-07T18:00:00Z"),
  };
  const run = (action: Parameters<typeof runFleetpalWrite>[1] = "fleetpal.open_work_order", request: unknown = { repairWorkOrderId: ORDER_ID, runId: RUN, version: PLANNED }) =>
    runFleetpalWrite(deps, action, { orgId: ORG, request });
  return { fp, store, rec, deps, run };
}

const writes = (fp: FakeFleetpal) => fp.calls.filter((c) => c.startsWith("POST"));

/** Stops a composite run at the given POST with a refusal, so the steps before it are recorded and those after are not. */
const refuseAt = (when: string): Fault => ({ when, kind: "status", status: 403, body: { detail: "stop here" } });

describe("writes run only from an approved 360 work order (D-RW24)", () => {
  it.each(["draft", "awaiting_approval", "rejected", "cancelled", "completed"] as const)("refuses a %s order before FleetPal is reached", async (status) => {
    const { fp, run } = setup({ order: approvedBillOrder({ status }) });
    expect(await run()).toEqual({ kind: "refused", reason: `order_not_approved: ${status}` });
    expect(fp.calls).toEqual([]);
  });

  it("refuses an order this org does not hold, and an org with no FleetPal key", async () => {
    const { fp, run, deps } = setup();
    expect(await run("fleetpal.open_work_order", { repairWorkOrderId: "55555555-5555-4555-8555-555555555555", runId: RUN, version: PLANNED })).toEqual({ kind: "refused", reason: "order_not_found" });
    deps.writerFor = async () => null;
    expect(await run()).toEqual({ kind: "refused", reason: "fleetpal_not_connected" });
    expect(fp.calls).toEqual([]);
  });

  it("refuses a request that carries anything but the order (the amount and unit are the approved order's, never the request's)", async () => {
    const { run } = setup();
    const out = await run("fleetpal.open_work_order", { repairWorkOrderId: ORDER_ID, runId: RUN, version: PLANNED, amount: 1 });
    expect(out.kind).toBe("refused");
  });

  it("resumes an in_fleetpal order — the same approved order after its work order was recorded", async () => {
    const { fp, run } = setup({ faults: [refuseAt("POST /v1/jobs")] });
    expect((await run()).kind).toBe("unconfirmed"); // the work order went out and was recorded; the job was refused
    const out = await run();
    expect(out.kind).toBe("done");
    expect(fp.posts("/v1/work-orders")).toBe(2); // one create, one complete
  });
});

describe("the executor proves the 360 approval before FleetPal is reached (D-RW32, D-RW41)", () => {
  it("names the approver and the approved version on its result; the desk's approved_by is not asked", async () => {
    const { run } = setup();
    expect(await run()).toMatchObject({ kind: "done", approvedBy: APPROVER, approvedVersion: PLANNED });
  });

  it("refuses an order with no approver recorded", async () => {
    const { fp, store, run } = setup();
    store.approval.approvedBy = null;
    expect(await run()).toEqual({ kind: "refused", reason: "order_not_approved: no approver recorded" });
    expect(fp.calls).toEqual([]);
  });

  it("refuses a stale version: a person's act on the order after the plan stops the write", async () => {
    const { fp, store, run } = setup();
    store.approval.bump = 1; // e.g. a bill attached within the approved amount, after the run planned at PLANNED
    expect(await run()).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^stale_version: planned at version 4, the order is at 5/) });
    // A plan from before an earlier version is as stale as one from after.
    expect(await run("fleetpal.open_work_order", { repairWorkOrderId: ORDER_ID, runId: RUN, version: PLANNED + 2 })).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^stale_version/) });
    expect(fp.calls).toEqual([]);
  });

  it("a resumed run's own recorded ids are not a stale version; another run's are", async () => {
    const { store, run } = setup({ faults: [refuseAt("POST /v1/jobs")] });
    expect((await run()).kind).toBe("unconfirmed"); // records the work order as RUN: version 5, then stops
    expect(await run()).toMatchObject({ kind: "done", approvedVersion: PLANNED });
    const other = setup({ faults: [refuseAt("POST /v1/jobs")] });
    await other.run("fleetpal.open_work_order", { repairWorkOrderId: ORDER_ID, runId: "88888888-8888-4888-8888-888888888888", version: PLANNED });
    expect((await other.run()).kind).toBe("refused");
    expect(store.recorded.length).toBeGreaterThan(0);
  });

  it("refuses an approver who no longer holds maintenance.approve_work_orders, or is no longer a member", async () => {
    const switchedOff = setup({ grants: [{ role: "fleet_manager", permission: "maintenance.approve_work_orders", allowed: false }] });
    expect(await switchedOff.run()).toEqual({ kind: "refused", reason: "approver_lacks_permission: the fleet_manager role does not hold maintenance.approve_work_orders" });
    expect(switchedOff.fp.calls).toEqual([]);
    const auditor = setup({ approverRole: "auditor" });
    expect((await auditor.run()).kind).toBe("refused");
    const gone = setup();
    gone.store.approval.approvedBy = "99999999-9999-4999-8999-999999999999";
    expect(await gone.run()).toEqual({ kind: "refused", reason: "approver_lacks_permission: no longer a member of this organisation" });
    expect(gone.fp.calls).toEqual([]);
  });
});

describe("the whole paperwork for a bill (fleetpal.open_work_order)", () => {
  it("writes the work order at our shop with the store, each job, the invoice and its file, then completes it", async () => {
    const { fp, store, run } = setup();
    const out = await run();
    expect(out.kind).toBe("done");
    expect(writes(fp)).toEqual([
      "POST /v1/work-orders",
      "POST /v1/jobs",
      "POST /v1/jobs",
      "POST /v1/purchase-order-invoices",
      `POST /v1/purchase-order-invoices/${fp.invoices[0]!.id}/attachments`,
      `POST /v1/work-orders/${fp.workOrders[0]!.id}/complete`,
    ]);
    const wo = fp.workOrders[0]!;
    expect(wo).toMatchObject({ unit: "UN01", shop: "SH01", status: "COMPLETED", priority: "LOW", repair_priority_class: "NON_SCHEDULED", started: "2026-12-01T12:00:00Z" });
    expect(String(wo.description)).toContain(fleetpalWorkOrderMarker(ORDER_ID));
    expect(fp.jobs.map((j) => [j.component, j.name])).toEqual([["cmpBrake", "Replace brake chamber"], ["cmpTire", "Mount and balance steer tire"]]);
    expect(fp.invoices[0]).toMatchObject({ purchase_order: fp.purchaseOrders[0]!.id, number: "INV-7781", date: "2026-12-01", amount: 612.4 });
    expect((fp.invoices[0]!.attachments as Array<{ filename: string }>).map((a) => a.filename)).toEqual([billFileName(SHA, "application/pdf")]);
    // Each id recorded on the 360 order as it was found or written, as the run that planned the action.
    expect(store.recorded.map((r) => [r.runId, Object.keys(r.ids)[0]])).toEqual([
      [RUN, "workOrderId"], [RUN, "jobIds"], [RUN, "jobIds"], [RUN, "purchaseOrderId"], [RUN, "invoiceId"],
    ]);
    expect(store.recorded[1]!.ids).toEqual({ jobIds: { 0: fp.jobs[0]!.id } });
    // F#5: FleetPal finished it, so the 360 order is recorded completed, as the same run, last.
    expect(store.completions).toEqual([{ orgId: ORG, runId: RUN, completed: true }]);
    expect(store.order.status).toBe("completed");
  });

  it("every write goes to the spec's own path, with no trailing slash (audit F#6)", async () => {
    const { fp, run } = setup();
    expect((await run()).kind).toBe("done");
    const posts = writes(fp);
    expect(posts).toHaveLength(6);
    for (const p of posts) expect(p).not.toMatch(/\/$/);
  });

  it("completes with the finish contract's empty body: FleetPal dates it now, and resets or closes nothing a person did not choose (F#11)", async () => {
    const { fp, run } = setup();
    expect((await run()).kind).toBe("done");
    expect(fp.bodies[`POST /v1/work-orders/${fp.workOrders[0]!.id}/complete`]).toEqual({});
  });

  it("a second run of a finished order writes nothing: the order is completed, so it is refused before FleetPal (F#5)", async () => {
    const { fp, run } = setup();
    await run();
    const before = fp.calls.length;
    expect(await run()).toEqual({ kind: "refused", reason: "order_not_approved: completed" });
    expect(fp.calls.length).toBe(before);
  });

  it("⚠ a work order FleetPal already shows COMPLETED is recorded completed on the 360 order, with no second complete (F#5)", async () => {
    // The first run sent the completion and never heard back (it landed): unconfirmed, the order still in_fleetpal.
    const { fp, store, run } = setup({ faults: [{ when: "POST /v1/work-orders/", kind: "timeout_after_write" }] });
    expect((await run()).kind).toBe("unconfirmed");
    expect(fp.workOrders[0]!.status).toBe("COMPLETED");
    expect(store.order.status).toBe("in_fleetpal");
    expect(store.completions).toEqual([]);
    // The next run finds it COMPLETED, sends nothing, and records the 360 order completed.
    const before = writes(fp).length;
    expect((await run()).kind).toBe("done");
    expect(writes(fp).length).toBe(before);
    expect(store.completions).toEqual([{ orgId: ORG, runId: RUN, completed: true }]);
    expect(store.order.status).toBe("completed");
  });

  it("a refused completion record after FleetPal completed is unconfirmed, never done — a person looks (F#5)", async () => {
    const { store, run } = setup();
    store.port.recordCompleted = async () => ({ refused: true as const, code: "not_allowed", message: "cannot complete" });
    const out = await run();
    expect(out.kind).toBe("unconfirmed");
    expect(JSON.stringify(out)).toContain("order_record_refused: not_allowed");
  });

  it("an own-shop order without a bill writes the work order and its jobs, and no purchase order, invoice or completion", async () => {
    const { fp, run } = setup({ order: approvedBillOrder({ workPlace: "own_shop", vendorLocationId: null, bill: null }) });
    expect((await run()).kind).toBe("done");
    expect(writes(fp)).toEqual(["POST /v1/work-orders", "POST /v1/jobs", "POST /v1/jobs"]);
    expect(fp.workOrders[0]).not.toHaveProperty("vendor_location");
  });
});

describe("⚠ a create after a timeout finds the first row and writes nothing twice (D-RW8, M16)", () => {
  it("the work order: the first run is unconfirmed, the next finds the row by unit + marker and does not create it again", async () => {
    const { fp, store, run } = setup({ faults: [{ when: "POST /v1/work-orders", kind: "timeout_after_write" }] });
    const first = await run();
    expect(first.kind).toBe("unconfirmed");
    expect(fp.workOrders).toHaveLength(1); // it landed
    expect(store.order.fleetpal.workOrderId).toBeNull(); // and we never saw its id
    const second = await run();
    expect(second.kind).toBe("done");
    expect(fp.workOrders).toHaveLength(1);
    expect(fp.calls.filter((c) => c === "POST /v1/work-orders")).toHaveLength(1);
    expect(store.order.fleetpal.workOrderId).toBe(fp.workOrders[0]!.id);
  });

  it("a job line: found again by its work order + line marker", async () => {
    const { fp, run } = setup({ faults: [{ when: "POST /v1/jobs", kind: "timeout_after_write" }] });
    expect((await run()).kind).toBe("unconfirmed");
    expect((await run()).kind).toBe("done");
    expect(fp.jobs.map((j) => String(j.description).endsWith(fleetpalJobMarker(0)) || String(j.description).endsWith(fleetpalJobMarker(1)))).toEqual([true, true]);
    expect(fp.jobs).toHaveLength(2);
  });

  it("the invoice: found again on its purchase order by number", async () => {
    const { fp, run } = setup({ faults: [{ when: "POST /v1/purchase-order-invoices", kind: "timeout_after_write" }] });
    expect((await run()).kind).toBe("unconfirmed");
    expect((await run()).kind).toBe("done");
    expect(fp.invoices).toHaveLength(1);
    expect(fp.calls.filter((c) => c === "POST /v1/purchase-order-invoices")).toHaveLength(1);
  });

  it("the file: an attachment of ours already on the invoice is not uploaded again", async () => {
    const { fp, run, deps } = setup();
    const upload = fp.writer.upload;
    let uploads = 0;
    deps.writerFor = async () => ({ ...fp.writer, upload: async (...a) => { uploads++; await upload(...a); throw new Error("socket hang up"); } });
    expect((await run()).kind).toBe("unconfirmed");
    deps.writerFor = async () => ({ ...fp.writer, upload: async (...a) => { uploads++; return upload(...a); } });
    expect((await run()).kind).toBe("done");
    expect(uploads).toBe(1);
  });
});

describe("⚠ an invoice number already on the purchase order settles as the duplicate it is", () => {
  it("records the invoice FleetPal already holds and creates none", async () => {
    const { fp, store, run } = setup({ faults: [refuseAt("POST /v1/purchase-order-invoices")] });
    await run(); // work order, jobs and purchase order recorded; the invoice POST refused
    const po = fp.purchaseOrders[0]!.id;
    fp.invoices.push({ url: "", id: "INTYPED", purchase_order: po, type: "STANDARD", number: "INV-7781", date: "2026-12-01", amount: 612.4, payable_to: null, payment_term: null, created: "x", updated: "x", attachments: [] });
    const before = fp.calls.length;
    const out = await run();
    expect(out).toMatchObject({ kind: "done", ids: { invoiceId: "INTYPED" } });
    expect(out.kind === "done" && out.wrote).not.toContain("invoice");
    expect(fp.calls.slice(before).filter((c) => c === "POST /v1/purchase-order-invoices")).toHaveLength(0);
    expect(store.order.fleetpal.invoiceId).toBe("INTYPED");
  });

  it("matches the number byte-exact (D-FP16): a different spelling is not ours, and FleetPal's own duplicate refusal is reported, not swallowed", async () => {
    const { fp, run } = setup({ faults: [refuseAt("POST /v1/purchase-order-invoices")] });
    await run(); // stops at the invoice, everything before it recorded
    // Typed by a person on ANOTHER order at the same store: FleetPal refuses the repeat with code `duplicate`.
    fp.purchaseOrders.push({ ...fp.purchaseOrders[0]!, id: "POOTHER", work_order: "WOOTHER" });
    fp.invoices.push({ url: "", id: "INELSE", purchase_order: "POOTHER", type: "STANDARD", number: "INV-7781", date: "2026-11-01", amount: 1, payable_to: null, payment_term: null, created: "x", updated: "x", attachments: [] });
    const out = await run();
    expect(out).toMatchObject({ kind: "refused" });
    expect(out.kind === "refused" && out.reason).toContain("number=duplicate");
  });
});

describe("⚠ every DB read is org-scoped — the service role bypasses RLS", () => {
  it("reads the unit and the shop with this org's filter, and the order through the port with this org", async () => {
    const { rec, store, run } = setup();
    await run();
    // The gate's pre-write check (F#3) and the step both read the unit and the shop: the same org-filtered tables.
    expect([...new Set(rec.queries.map((q) => q.table))].sort()).toEqual(["fleetpal_shops", "fleetpal_units", "memberships", "org_role_permissions"]);
    expectOrgScoped(rec, ORG);
    expect(new Set(store.reads)).toEqual(new Set([ORG]));
  });
});

describe("refusing rather than choosing", () => {
  it("two active FleetPal units for one truck is unit_ambiguous, before any FleetPal call", async () => {
    const { fp, run } = setup({ units: ["UN01", "UN02"] });
    expect(await run()).toMatchObject({ kind: "refused", reason: expect.stringContaining("unit_ambiguous") });
    expect(fp.calls).toEqual([]);
  });

  it("no unit, or not exactly one shop, refuses", async () => {
    expect(await setup({ units: [] }).run()).toEqual({ kind: "refused", reason: "unit_not_in_fleetpal" });
    expect(await setup({ shops: ["SH01", "SH02"] }).run()).toMatchObject({ kind: "refused", reason: expect.stringContaining("shop_ambiguous") });
  });

  it.each([
    ["priority", { priority: null }, "order_missing_priority"],
    ["repair class", { repairPriorityClass: null }, "order_missing_repair_priority_class"],
    ["start", { startedAt: null }, "order_missing_started_at"],
  ] as const)("an order without its %s is refused, never defaulted", async (_what, over, reason) => {
    const { fp, run } = setup({ order: approvedBillOrder(over) });
    expect(await run()).toEqual({ kind: "refused", reason });
    expect(fp.calls).toEqual([]);
  });

  it("no WORK_ORDER purchase order raised is a stop, never a POST — and after the work order and jobs went out it is unconfirmed", async () => {
    const { fp, run } = setup({ raisesPurchaseOrder: false });
    const out = await run();
    expect(out.kind).toBe("unconfirmed");
    expect(out.kind === "unconfirmed" && out.detail).toContain("no_work_order_po");
    expect(fp.calls.some((c) => c === "POST /v1/purchase-orders")).toBe(false);
  });
});

describe("lane W refusing to record an id", () => {
  it("after a write went out, a refused record is unconfirmed — never 'nothing went out'", async () => {
    const { store, run } = setup();
    store.port.recordFleetpalIds = async () => ({ refused: true as const, code: "fleetpal_conflict", message: "already records a different workOrderId" });
    const out = await run();
    expect(out.kind).toBe("unconfirmed");
    expect(out.kind === "unconfirmed" && out.detail).toContain("order_record_refused: fleetpal_conflict");
  });

  it("a request without the run that planned it is refused before anything is read", async () => {
    const { fp, store, run } = setup();
    expect((await run("fleetpal.open_work_order", { repairWorkOrderId: ORDER_ID })).kind).toBe("refused");
    expect(store.reads).toEqual([]);
    expect(fp.calls).toEqual([]);
  });
});

describe("what the runner is told", () => {
  it("a look-up FleetPal rate-limits, before anything was sent, waits for Retry-After", async () => {
    const limit: Fault = { when: "GET /v1/work-orders/", kind: "status", status: 429, body: { detail: "slow down" }, retryAfter: "120" };
    const { fp, run } = setup({ faults: [limit, limit, limit, limit, limit] });
    expect(await run()).toEqual({ kind: "retry_later", until: "2026-12-07T18:02:00.000Z", reason: "fleetpal_rate_limit" });
    expect(writes(fp)).toEqual([]);
  });

  it("a 403 on the first create is refused with the vendor's detail, nothing recorded", async () => {
    const { store, run } = setup({ faults: [{ when: "POST /v1/work-orders", kind: "status", status: 403, body: { detail: "Access denied by policy work-orders" } }] });
    expect(await run()).toEqual({ kind: "refused", reason: "fleetpal_forbidden_403: Access denied by policy work-orders" });
    expect(store.recorded).toEqual([]);
  });

  // Audit 2026-12-09 F#4: an outage in 360's own data is a wait, never a refusal that spends an attempt.
  const RETRY = { kind: "retry_later", until: "2026-12-07T18:05:00.000Z", reason: "360_read_failed" };

  it("a 360 table that does not answer, before anything was sent, is retried — not refused", async () => {
    const { fp, run } = setup({ failing: "fleetpal_units" });
    expect(await run()).toEqual(RETRY);
    expect(writes(fp)).toEqual([]);
  });

  it("an approver's membership that cannot be read is retried, not refused as a missing permission", async () => {
    const { fp, run } = setup({ failing: "memberships" });
    expect(await run()).toEqual(RETRY);
    expect(writes(fp)).toEqual([]);
  });

  it("an order port that throws is retried", async () => {
    const { deps } = setup();
    const broken: FleetpalWriteDeps = { ...deps, orders: { ...deps.orders, read: async () => { throw new Error("statement timeout"); } } };
    expect(await runFleetpalWrite(broken, "fleetpal.open_work_order", { orgId: ORG, request: { repairWorkOrderId: ORDER_ID, runId: RUN, version: PLANNED } })).toEqual(RETRY);
  });

  it("bill storage that fails AFTER the work order went out is unconfirmed — never 'nothing went out'", async () => {
    const { deps, fp } = setup();
    let reads = 0;
    // The pre-write check reads the file first (it is there); the attach step's read then fails.
    const flaky: FleetpalWriteDeps = { ...deps, billFiles: { read: async (o, id) => (++reads === 1 ? deps.billFiles.read(o, id) : Promise.reject(new Error("storage 503"))) } };
    const out = await runFleetpalWrite(flaky, "fleetpal.open_work_order", { orgId: ORG, request: { repairWorkOrderId: ORDER_ID, runId: RUN, version: PLANNED } });
    expect(out.kind).toBe("unconfirmed");
    expect(out.kind === "unconfirmed" && out.detail).toMatch(/^360_read_failed: bill file: storage 503/);
    expect(writes(fp).length).toBeGreaterThan(0);
  });

  it("a 5xx on a write is unconfirmed — it may have landed", async () => {
    const { run } = setup({ faults: [{ when: "POST /v1/work-orders", kind: "status", status: 502, body: null }] });
    expect((await run()).kind).toBe("unconfirmed");
  });
});

describe("one action, not seven (audit F#10)", () => {
  it("the six single writes are not actions: a request naming one job line is refused, and none of their names is answered", async () => {
    const { fp, run } = setup();
    expect((await run("fleetpal.open_work_order", { repairWorkOrderId: ORDER_ID, runId: RUN, version: PLANNED, lineIndex: 0 })).kind).toBe("refused");
    expect(fp.calls).toEqual([]);
  });
});

describe("a credit is refused by name (audit F#13)", () => {
  it("a negative bill stops before FleetPal with bill_is_a_credit, never a generic error mid-run", async () => {
    const order = approvedBillOrder();
    const { fp, run } = setup({ order: { ...order, bill: { ...order.bill!, amount: -84.5 } } });
    expect(await run()).toEqual({ kind: "refused", reason: expect.stringMatching(/^bill_is_a_credit: /) });
    expect(fp.calls).toEqual([]);
  });
});

describe("the production writer", () => {
  it("uploads through the client's own multipart send: one POST, the spec's `file` part, never retried (D-RW51)", async () => {
    const seen: RequestInit[] = [];
    const fetchImpl = (async (_: unknown, init?: RequestInit) => {
      seen.push(init ?? {});
      return new Response(JSON.stringify({ detail: "unavailable" }), { status: 503 });
    }) as unknown as typeof fetch;
    const client = new FleetpalClient({ apiKey: "k", baseUrl: "https://openapi.fleetpal.io", fetchImpl, maxRetries: 4, sleep: async () => undefined });
    const file = { bytes: new Uint8Array([1, 2, 3]), filename: "a.pdf", contentType: "application/pdf" };
    await expect(writerOfClient(client).upload("/v1/purchase-order-invoices/IN1/attachments/", file, {} as never)).rejects.toMatchObject({ status: 503 });
    expect(seen).toHaveLength(1);
    expect(seen[0]!.method).toBe("POST");
    expect([...(seen[0]!.body as FormData).keys()]).toEqual(["file"]);
    expect(client.log).toHaveLength(1);
  });
});

/**
 * D-RW52: a bill matched to a FleetPal work order the office opened drafts a 360 order carrying it (0752: stored at
 * draft, so `fleetpal.workOrderId` already holds it). The write reuses that work order and its jobs, matched by
 * component, and never creates either.
 */
describe("⚠ a work order the office opened is reused, never re-created (D-RW52)", () => {
  const OFFICE_WO = "WOOFFICE";
  /** The office's work order and jobs as FleetPal holds them, with the WORK_ORDER purchase order it raised. */
  function officeSetup(opts: { jobs?: Array<{ id: string; component: string }>; unit?: string; status?: string; order?: Partial<RepairOrderForFleetpal> } = {}) {
    const t = setup({
      order: approvedBillOrder({
        fleetpal: { workOrderId: OFFICE_WO, purchaseOrderId: null, invoiceId: null, jobIds: {}, workOrderFromDraft: OFFICE_WO },
        ...opts.order,
      }),
    });
    const stamp = "2026-12-01T12:00:00Z";
    t.fp.workOrders.push({
      url: "", id: OFFICE_WO, number: 9001, reference_number: "WO-9001", status: opts.status ?? "OPEN", unit: opts.unit ?? "UN01", shop: "SH01",
      priority: "MEDIUM", repair_priority_class: "NON_SCHEDULED", description: "Brakes and steer tire (typed by the office)",
      scheduled_start: null, started: stamp, expected_completion: null, completed: null, cancellation_reason: "", created: stamp, updated: stamp, total: null,
    });
    for (const j of opts.jobs ?? [{ id: "JBOFF1", component: "cmpBrake" }, { id: "JBOFF2", component: "cmpTire" }]) {
      t.fp.jobs.push({
        url: "", id: j.id, work_order: OFFICE_WO, name: "office job", description: "", source: "MANUAL", component: j.component,
        reason_for_repair: null, complaint: null, pm_schedule: null, defect: null, issue: null, billable: false, items_count: 0, total: null, created: stamp, updated: stamp,
      });
    }
    t.fp.purchaseOrders.push({
      url: "", id: "POOFFICE", number: 9002, reference_number: "PO-9002", type: "WORK_ORDER", status: "OPEN", shop: "SH01", vendor_location: "VL01",
      payable_to: null, work_order: OFFICE_WO, description: "", payment_method: null, date_last_received: null, closed_on: null, canceled_on: null,
      cancellation_reason: "", invoices_count: 0, total_invoices: null, payments_count: 0, total_payments: null, total_items: null, created: stamp, updated: stamp,
    });
    return t;
  }

  it("types only what is missing onto the office's work order: its jobs claimed by component, then the invoice, file and completion", async () => {
    const { fp, store, run } = officeSetup();
    const out = await run();
    expect(out).toMatchObject({ kind: "done", ids: { jobIds: { 0: "JBOFF1", 1: "JBOFF2" }, purchaseOrderId: "POOFFICE" } });
    expect(fp.posts("/v1/work-orders")).toBe(1); // the completion only (`/v1/work-orders/WOOFFICE/complete`)
    expect(fp.calls).toContain(`POST /v1/work-orders/${OFFICE_WO}/complete`);
    expect(fp.posts("/v1/jobs")).toBe(0);
    expect(fp.workOrders).toHaveLength(1);
    expect(fp.jobs).toHaveLength(2);
    expect(store.order.fleetpal).toMatchObject({ workOrderId: OFFICE_WO, jobIds: { "0": "JBOFF1", "1": "JBOFF2" } });
  });

  it("⚠ stops office_job_missing when a line's component has no job on the office's work order — nothing sent, nothing recorded", async () => {
    const { fp, store, run } = officeSetup({ jobs: [{ id: "JBOFF1", component: "cmpBrake" }] });
    expect(await run()).toEqual({ kind: "refused", reason: expect.stringMatching(/^office_job_missing: line 2 .*cmpTire/) });
    expect(writes(fp)).toEqual([]);
    expect(fp.jobs).toHaveLength(1);
    expect(store.recorded).toEqual([]);
  });

  it("stops office_job_ambiguous on two jobs for one component, and on two lines sharing the only job", async () => {
    const twoJobs = officeSetup({ jobs: [{ id: "JBA", component: "cmpBrake" }, { id: "JBB", component: "cmpBrake" }, { id: "JBT", component: "cmpTire" }] });
    expect(await twoJobs.run()).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^office_job_ambiguous: line 1/) });
    const sameLine = officeSetup({
      jobs: [{ id: "JBA", component: "cmpBrake" }],
      order: { jobLines: [{ componentFleetpalId: "cmpBrake", description: "Left chamber" }, { componentFleetpalId: "cmpBrake", description: "Right chamber" }] },
    });
    expect(await sameLine.run()).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^office_job_ambiguous: line 2/) });
    expect(writes(twoJobs.fp)).toEqual([]);
    expect(writes(sameLine.fp)).toEqual([]);
  });

  it("refuses an office work order now on another unit, or canceled, before anything is sent", async () => {
    const moved = officeSetup({ unit: "UN99" });
    expect(await moved.run()).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^office_work_order_other_unit/) });
    const canceled = officeSetup({ status: "CANCELED" });
    expect(await canceled.run()).toEqual({ kind: "refused", reason: "office_work_order_canceled" });
    expect(writes(moved.fp)).toEqual([]);
    expect(writes(canceled.fp)).toEqual([]);
  });

  it("refuses an order whose recorded work order is not the one its draft named", async () => {
    const { fp, run } = officeSetup({ order: { fleetpal: { workOrderId: "WOOTHER", purchaseOrderId: null, invoiceId: null, jobIds: {}, workOrderFromDraft: OFFICE_WO } } });
    expect(await run()).toMatchObject({ kind: "refused", reason: expect.stringMatching(/^office_work_order_mismatch/) });
    expect(fp.calls).toEqual([]);
  });

  it("a 360-opened order is untouched by the rule: with no draft id it still creates its own work order and jobs", async () => {
    const { fp, run } = setup();
    expect((await run()).kind).toBe("done");
    expect(fp.posts("/v1/jobs")).toBe(2);
  });
});
