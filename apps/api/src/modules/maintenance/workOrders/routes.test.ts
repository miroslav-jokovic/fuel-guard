import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { APPROVE_WORK_ORDERS_PERMISSION, shippedPermission, type AuthContext, type RepairCanWaitListResponse, type RepairWorkOrderListResponse, type RepairWorkOrderRunResponse } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";
import { checkRepairStore, draftRepairWorkOrder, recordFleetpalIds, REPAIR_WORK_ORDER_LIST_LIMIT } from "./repairWorkOrders.js";
import { recordRepairOrderCompleted } from "./repairWorkOrderCompleted.js";

/**
 * `/api/maintenance/repair-work-orders` through the real mount (REPAIR-WORKER-PLAN D-RW24, D-RW25, RW-W2): who
 * reads and who approves, what each act asks of 0737's functions, how their SQLSTATEs reach the screen, that the
 * vendor store is checked through fleetpal's reader, and that every query is the session's carrier. The SQL is
 * `supabase/tests/repair-work-orders.test.mjs`'s. Fixtures are invented.
 */

const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const TRUCK = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const ORDER = "50000000-0000-4000-8000-00000000000a";
const RUN = "60000000-0000-4000-8000-00000000000a";
const MANAGER = "90000000-0000-4000-8000-0000000000a0";
const STORE = "fp-loc-1";
const OLD_STORE = "fp-loc-2";

const ctx = (userId: string, role: string): AuthContext => ({ userId, email: `${role}@example.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = {
  manager: ctx(MANAGER, "fleet_manager"),
  admin: ctx("90000000-0000-4000-8000-0000000000a1", "admin"),
  // Views Maintenance, manages nothing: reads the list, approves nothing.
  auditor: ctx("90000000-0000-4000-8000-0000000000a2", "auditor"),
  driver: ctx("90000000-0000-4000-8000-0000000000a4", "driver"),
};

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

const call = (path: string, token: string, init: RequestInit = {}) =>
  fetch(`${baseUrl}/api/maintenance/repair-work-orders${path}`, { ...init, headers: { "content-type": "application/json", Authorization: `Bearer ${token}` } });
const post = (path: string, token: string, body: unknown = {}) => call(path, token, { method: "POST", body: JSON.stringify(body) });
const patch = (path: string, token: string, body: unknown) => call(path, token, { method: "PATCH", body: JSON.stringify(body) });

const order = (o: Record<string, unknown> = {}) => ({
  id: ORDER,
  org_id: ORG,
  status: "awaiting_approval",
  version: 3,
  unit_kind: "truck",
  vehicle_id: TRUCK,
  trailer_id: null,
  work_place: "vendor",
  fleetpal_vendor_location_id: STORE,
  job_lines: [{ component_fleetpal_id: "cmp-1", description: "Replace left steer tire", amount: "412.50" }],
  estimate: "412.50",
  approved_amount: null,
  bill_invoice_number: null,
  bill_invoice_date: null,
  bill_amount: null,
  bill_sha256: null,
  document_source_id: null,
  source: "case",
  breakdown_id: null,
  drafted_by_kind: "user",
  drafted_by_user: MANAGER,
  approved_by: null,
  approved_at: null,
  fleetpal_work_order_id: null,
  priority: null,
  repair_priority_class: null,
  started: null,
  created_at: "2026-12-07T15:00:00.000Z",
  updated_at: "2026-12-07T15:00:00.000Z",
  ...o,
});

type RpcAnswer = unknown | { error: { code: string; message: string } };

function seed(over: { orders?: Record<string, unknown>[]; grants?: Record<string, unknown>[]; rpc?: Record<string, RpcAnswer>; runs?: Record<string, unknown>[]; steps?: Record<string, unknown>[]; cases?: Record<string, unknown>[]; events?: Record<string, unknown>[] } = {}): SupabaseRecorder {
  rec = createSupabaseRecorder({
    tables: {
      org_role_surface_access: [],
      user_surface_access: [],
      org_role_permissions: postgrestFixture((over.grants ?? []).map((g) => ({ org_id: ORG, ...g }))),
      repair_work_orders: postgrestFixture(over.orders ?? [order()]),
      vehicles: postgrestFixture([{ id: TRUCK, org_id: ORG, unit_number: "702", vin: null, plate: null }]),
      trailers: postgrestFixture([]),
      fleetpal_vendor_locations: postgrestFixture([
        { org_id: ORG, fleetpal_id: STORE, vendor_fleetpal_id: "v-1", name: "Interstate Tire 14", phone: null, address: null, city: "Joliet", state: "IL", zip_code: null, archived_at: null, kinds: ["REPAIR_SERVICES"] },
        { org_id: ORG, fleetpal_id: OLD_STORE, vendor_fleetpal_id: "v-1", name: "Interstate Tire 9", phone: null, address: null, city: "Gary", state: "IN", zip_code: null, archived_at: "2026-01-01T00:00:00Z", kinds: ["REPAIR_SERVICES"] },
      ]),
      fleetpal_vendors: postgrestFixture([{ org_id: ORG, fleetpal_id: "v-1", name: "Interstate Tire" }]),
      user_profiles: [],
      audit_logs: [],
      ops_playbook_runs: postgrestFixture(over.runs ?? []),
      ops_playbook_steps: postgrestFixture(over.steps ?? []),
      breakdowns: postgrestFixture(over.cases ?? []),
      breakdown_events: postgrestFixture(over.events ?? []),
    },
    rpc: (fn: string) => {
      if (over.rpc && fn in over.rpc) return over.rpc[fn];
      if (fn === "org_member_directory") return [{ user_id: MANAGER, email: "manager@example.test", full_name: "Morgan Shop" }];
      if (fn === "act_on_repair_work_order") return { id: ORDER, status: "approved", version: 4 };
      return null;
    },
  });
  holder.client = rec.client;
  return rec;
}

const rpcArgs = (fn: string) => rec.rpcs().filter((r) => r.fn === fn).map((r) => r.args as Record<string, unknown>);
const audits = () => rec.writtenRows("audit_logs") as Record<string, unknown>[];
// `user_profiles` is keyed by user; `memberLabels` reads it only for somebody who left the carrier.
const EXEMPT = { exempt: ["user_profiles"] };

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (t: string): Promise<AuthContext> => {
    const found = CTX[t];
    if (!found) throw new Error("bad token");
    return found;
  };
  await new Promise<void>((done) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
});
afterAll(async () => closeTestServer(server));

describe("who reads and who approves (D-RW25)", () => {
  it("ships the approval to the roles that manage Maintenance, derived from the matrix, and to no viewer", () => {
    expect(shippedPermission("fleet_manager", APPROVE_WORK_ORDERS_PERMISSION)).toBe(true);
    expect(shippedPermission("auditor", APPROVE_WORK_ORDERS_PERMISSION)).toBe(false);
    expect(shippedPermission("driver", APPROVE_WORK_ORDERS_PERMISSION)).toBe(false);
    expect(shippedPermission("admin", APPROVE_WORK_ORDERS_PERMISSION)).toBe(true);
  });

  it("lets a Maintenance viewer read the list and refuses a driver", async () => {
    seed();
    expect((await call("/", "auditor")).status).toBe(200);
    expect((await call("/", "driver")).status).toBe(403);
  });

  it("refuses approve, reject and edit to a viewer without the permission, before any function is called", async () => {
    seed();
    expect((await post(`/${ORDER}/approve`, "auditor", { version: 3 })).status).toBe(403);
    expect((await post(`/${ORDER}/reject`, "auditor", { version: 3, reason: "Too dear" })).status).toBe(403);
    expect((await patch(`/${ORDER}`, "auditor", { version: 3, estimate: 100 })).status).toBe(403);
    expect(rpcArgs("act_on_repair_work_order")).toHaveLength(0);
  });

  it("the store picker searches this carrier's live repair stores, by every word typed (W#7)", async () => {
    seed();
    const res = await call("/stores?q=interstate%20joliet", "manager");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stores: [{ fleetpalId: STORE, name: "Interstate Tire 14", vendorName: "Interstate Tire", city: "Joliet", state: "IL" }] });
    expectOrgScoped(rec, ORG, EXEMPT);
    // The archived store in Gary matches "interstate" but is never offered: `checkRepairStore` would refuse it.
    expect(((await (await call("/stores?q=interstate", "manager")).json()) as { stores: unknown[] }).stores).toHaveLength(1);
    expect((await call("/stores?q=i", "manager")).status).toBe(422);
    // A read of shop names, on the page's own gate: a viewer may search, a driver (no Maintenance) may not.
    expect((await call("/stores?q=interstate", "auditor")).status).toBe(200);
    expect((await call("/stores?q=interstate", "driver")).status).toBe(403);
  });

  it("follows the carrier's switch: a manager switched off is refused, an auditor switched on approves", async () => {
    seed({ grants: [{ role: "fleet_manager", permission: APPROVE_WORK_ORDERS_PERMISSION, allowed: false }] });
    expect((await post(`/${ORDER}/approve`, "manager", { version: 3 })).status).toBe(403);
    seed({ grants: [{ role: "auditor", permission: APPROVE_WORK_ORDERS_PERMISSION, allowed: true }] });
    expect((await post(`/${ORDER}/approve`, "auditor", { version: 3 })).status).toBe(200);
  });
});

// D-RW66: the `repair_work_orders` worker's runs, as ops stores them (0691). Invented.
const RUN_AT = "2026-12-09T10:00:00.000Z";
const run = (o: Record<string, unknown> = {}) => ({
  id: RUN, org_id: ORG, created_at: RUN_AT, updated_at: "2026-12-09T11:00:00.000Z", playbook_key: "repair_work_orders", playbook_version: 1,
  subject_kind: "repair_work_order", subject_id: ORDER, state: "held", outcome: null, reason: "attempts_exhausted", due_at: RUN_AT, ended_at: "2026-12-09T11:00:00.000Z",
  ...o,
});

describe("why an approved order is not in FleetPal (D-RW66)", () => {
  it("lists an approved order with its newest worker run, and reads no run for an order still waiting on a person", async () => {
    seed({
      orders: [order({ status: "approved", approved_by: MANAGER, approved_at: RUN_AT }), order({ id: "50000000-0000-4000-8000-00000000000b" })],
      runs: [run(), run({ id: "60000000-0000-4000-8000-00000000000b", created_at: "2026-12-08T10:00:00.000Z", state: "resolved", reason: null })],
    });
    const body = (await (await call("/", "auditor")).json()) as RepairWorkOrderListResponse;
    const byId = new Map(body.orders.map((o) => [o.id, o]));
    expect(byId.get(ORDER)!.fleetpalRun).toEqual({ runId: RUN, state: "held", reason: "attempts_exhausted", updatedAt: "2026-12-09T11:00:00.000Z" });
    expect(byId.get("50000000-0000-4000-8000-00000000000b")!.fleetpalRun).toBeNull();
    const asked = rec.forTable("ops_playbook_runs");
    expect(asked, "one read, of the approved order only").toHaveLength(1);
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("answers the order's own run, step by step, with the playbook's words for its holds; none is a 404", async () => {
    seed({
      orders: [order({ status: "approved" })],
      runs: [run()],
      steps: [{ id: "s1", org_id: ORG, run_id: RUN, run_created_at: RUN_AT, kind: "gate", outcome: "held", hold_reason: "attempts_exhausted", step_key: "gate", attempt: 3, mode: "on", principal: null, action_id: null, detail: {}, created_at: "2026-12-09T11:00:00.000Z" }],
    });
    const res = await call(`/${ORDER}/run`, "auditor");
    expect(res.status).toBe(200);
    const body = (await res.json()) as RepairWorkOrderRunResponse;
    expect(body.timeline.run).toMatchObject({ id: RUN, state: "held", reason: "attempts_exhausted" });
    expect(body.timeline.steps).toHaveLength(1);
    expect(body.holdLabels.not_submitted).toMatch(/draft/i);
    expectOrgScoped(rec, ORG, EXEMPT);

    seed({ orders: [order({ status: "approved" })] });
    expect((await call(`/${ORDER}/run`, "auditor")).status).toBe(404);
    expect((await call(`/${ORDER}/run`, "driver")).status).toBe(403);
  });
});

describe("the list", () => {
  it("names the unit, the store and the person who drafted it, and reads only this carrier's rows", async () => {
    seed();
    const res = await call("/", "auditor");
    const body = (await res.json()) as RepairWorkOrderListResponse;
    expect(body.orders).toHaveLength(1);
    const o = body.orders[0]!;
    expect(o.unit).toEqual({ kind: "truck", id: TRUCK, number: "702" });
    expect(o.vendorPlace).toMatchObject({ name: "Interstate Tire 14", vendorName: "Interstate Tire", city: "Joliet" });
    expect(o.jobLines).toEqual([{ componentFleetpalId: "cmp-1", description: "Replace left steer tire", amount: 412.5 }]);
    expect(o.estimate).toBe(412.5);
    expect(o.draftedBy).toEqual({ kind: "user", name: "Morgan Shop" });
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("a newer order waiting for approval is listed even behind a full page of older orders FleetPal holds (audit W#5)", async () => {
    const id = (n: number) => `40000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const held = Array.from({ length: REPAIR_WORK_ORDER_LIST_LIMIT }, (_, n) =>
      order({ id: id(n), status: "in_fleetpal", fleetpal_work_order_id: `wo-${n}`, created_at: new Date(Date.UTC(2026, 10, 1, 0, n)).toISOString() }),
    );
    seed({ orders: [...held, order({ created_at: "2026-12-09T15:00:00.000Z" })] });
    const body = (await (await call("/", "auditor")).json()) as RepairWorkOrderListResponse;
    const waiting = body.orders.filter((o) => o.status === "awaiting_approval");
    expect(waiting.map((o) => o.id)).toEqual([ORDER]);
    // The held ones come newest first, at most a page of them.
    const inFleetpal = body.orders.filter((o) => o.status === "in_fleetpal");
    expect(inFleetpal).toHaveLength(REPAIR_WORK_ORDER_LIST_LIMIT);
    expect(inFleetpal[0]!.id).toBe(id(REPAIR_WORK_ORDER_LIST_LIMIT - 1));
    expectOrgScoped(rec, ORG, EXEMPT);
  });
});

describe("FleetPal's three fields and the bill file (D-RW33, 0742)", () => {
  const SOURCE = "30000000-0000-4000-8000-00000000000a";
  it("the list carries priority, repair class, start time, and the bill's SHA-256 and source for lane F", async () => {
    seed({
      orders: [
        order({
          priority: "HIGH",
          repair_priority_class: "EMERGENCY",
          started: "2026-12-08T20:30:00+00:00",
          bill_invoice_number: "INV-1001",
          bill_invoice_date: "2026-12-01",
          bill_amount: "412.50",
          bill_sha256: "a".repeat(64),
          document_source_id: SOURCE,
        }),
      ],
    });
    const o = ((await (await call("/", "auditor")).json()) as RepairWorkOrderListResponse).orders[0]!;
    expect(o).toMatchObject({ priority: "HIGH", repairPriorityClass: "EMERGENCY", started: "2026-12-08T20:30:00+00:00" });
    expect(o.bill).toEqual({ invoiceNumber: "INV-1001", invoiceDate: "2026-12-01", amount: 412.5, sha256: "a".repeat(64), documentSourceId: SOURCE });
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("an empty order says so: all three null, no bill", async () => {
    seed();
    const o = ((await (await call("/", "auditor")).json()) as RepairWorkOrderListResponse).orders[0]!;
    expect(o).toMatchObject({ priority: null, repairPriorityClass: null, started: null, bill: null });
  });

  it("an edit sends the three to 0742's `edited`, null clearing one", async () => {
    seed({ rpc: { act_on_repair_work_order: { id: ORDER, status: "awaiting_approval", version: 4 } } });
    const res = await patch(`/${ORDER}`, "manager", { version: 3, priority: "MEDIUM", repairPriorityClass: null, started: "2026-12-08T14:30:00.000Z" });
    expect(res.status).toBe(200);
    expect(rpcArgs("act_on_repair_work_order")[0]!.p_payload).toEqual({ priority: "MEDIUM", repair_priority_class: null, started: "2026-12-08T14:30:00.000Z" });
  });

  it("values outside FleetPal's enums, and a start time with no offset, are refused before the database", async () => {
    seed();
    for (const body of [{ priority: "URGENT" }, { priority: "high" }, { repairPriorityClass: "ROADSIDE" }, { started: "2026-12-08T14:30:00" }, { started: "2026-12-08" }]) {
      expect((await patch(`/${ORDER}`, "manager", { version: 3, ...body })).status).toBe(400);
    }
    expect(rpcArgs("act_on_repair_work_order")).toHaveLength(0);
  });

  it("approving without them is 0742's RW004, answered 422 with the missing fields named", async () => {
    seed({ rpc: { act_on_repair_work_order: { error: { code: "RW004", message: "missing_value: approving needs FleetPal's priority, repair_priority_class, started (D-RW33)" } } } });
    const res = await post(`/${ORDER}/approve`, "manager", { version: 3 });
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("priority, repair_priority_class, started");
  });

  it("a worker's draft passes its proposal through, and no default for the rest", async () => {
    seed({ rpc: { draft_repair_work_order: { id: ORDER, created: true, status: "draft", version: 1 } } });
    await draftRepairWorkOrder(rec.client as never, ORG, { runId: RUN }, {
      unit: { kind: "truck", id: TRUCK },
      source: "case",
      breakdownId: "40000000-0000-4000-8000-00000000000a",
      repairPriorityClass: "EMERGENCY",
    });
    expect(rpcArgs("draft_repair_work_order")[0]!.p_input).toMatchObject({ priority: null, repair_priority_class: "EMERGENCY", started: null });
  });
});

describe("submit, cancel and note (audit W#7)", () => {
  it("are the approver's acts: refused to a viewer without the permission before any function is called", async () => {
    seed();
    expect((await post(`/${ORDER}/submit`, "auditor", { version: 3 })).status).toBe(403);
    expect((await post(`/${ORDER}/cancel`, "auditor", { version: 3 })).status).toBe(403);
    expect((await post(`/${ORDER}/note`, "auditor", { version: 3, note: "Called the shop" })).status).toBe(403);
    expect(rpcArgs("act_on_repair_work_order")).toHaveLength(0);
  });

  it("submits a draft as the person, at the version the screen saw, and audits it", async () => {
    seed({ rpc: { act_on_repair_work_order: { id: ORDER, status: "awaiting_approval", version: 4 } } });
    const res = await post(`/${ORDER}/submit`, "manager", { version: 3 });
    expect(res.status).toBe(200);
    expect(rpcArgs("act_on_repair_work_order")).toEqual([
      { p_org: ORG, p_actor: MANAGER, p_run: null, p_id: ORDER, p_version: 3, p_action: "submitted", p_payload: {} },
    ]);
    expect(audits()).toEqual([expect.objectContaining({ action: "repair_work_order.submitted", entity_id: ORDER })]);
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("an incomplete draft's submit is 0737's RW004, answered 422 in words", async () => {
    seed({ rpc: { act_on_repair_work_order: { error: { code: "RW004", message: "missing_value: every job line needs its VMRS component" } } } });
    const res = await post(`/${ORDER}/submit`, "manager", { version: 3 });
    expect(res.status).toBe(422);
    expect(JSON.stringify(await res.json())).toContain("Every job line needs its VMRS component");
    expect(audits()).toEqual([]);
  });

  it("cancels with or without a reason, keeping one when given", async () => {
    seed({ rpc: { act_on_repair_work_order: { id: ORDER, status: "cancelled", version: 4 } } });
    expect((await post(`/${ORDER}/cancel`, "manager", { version: 3 })).status).toBe(200);
    expect((await post(`/${ORDER}/cancel`, "manager", { version: 3, reason: " Duplicate of the shop's own order " })).status).toBe(200);
    expect(rpcArgs("act_on_repair_work_order").map((a) => [a.p_action, a.p_payload])).toEqual([
      ["cancelled", {}],
      ["cancelled", { reason: "Duplicate of the shop's own order" }],
    ]);
    expect(audits().map((a) => (a.meta as Record<string, unknown>).reason)).toEqual([null, "Duplicate of the shop's own order"]);
  });

  it("an order FleetPal already holds cannot be cancelled: 0754's RW003 is a 409", async () => {
    seed({ rpc: { act_on_repair_work_order: { error: { code: "RW003", message: "invalid_action: work order x is already open in FleetPal, so it cannot be cancelled" } } } });
    expect((await post(`/${ORDER}/cancel`, "manager", { version: 3 })).status).toBe(409);
  });

  it("a note needs words; it is kept in 0737's event, and the audit log says only that one was left", async () => {
    seed();
    expect((await post(`/${ORDER}/note`, "manager", { version: 3, note: "  " })).status).toBe(400);
    expect(rpcArgs("act_on_repair_work_order")).toHaveLength(0);
    seed({ rpc: { act_on_repair_work_order: { id: ORDER, status: "awaiting_approval", version: 4 } } });
    expect((await post(`/${ORDER}/note`, "manager", { version: 3, note: "Shop says Thursday" })).status).toBe(200);
    expect(rpcArgs("act_on_repair_work_order")[0]).toMatchObject({ p_action: "note", p_payload: { note: "Shop says Thursday" } });
    const audit = audits()[0]!;
    expect(audit.action).toBe("repair_work_order.noted");
    expect(JSON.stringify(audit.meta)).not.toContain("Thursday");
  });
});

describe("approve and reject", () => {
  it("approves as the person, at the version the screen saw, and audits it", async () => {
    seed();
    const res = await post(`/${ORDER}/approve`, "manager", { version: 3 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: ORDER, status: "approved", version: 4 });
    expect(rpcArgs("act_on_repair_work_order")).toEqual([
      { p_org: ORG, p_actor: MANAGER, p_run: null, p_id: ORDER, p_version: 3, p_action: "approved", p_payload: {} },
    ]);
    expect(audits()).toEqual([expect.objectContaining({ org_id: ORG, actor_id: MANAGER, action: "repair_work_order.approved", entity_id: ORDER })]);
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("an order with no breakdown writes nothing on any case (D-RW78)", async () => {
    seed();
    expect((await post(`/${ORDER}/approve`, "manager", { version: 3 })).status).toBe(200);
    expect(rpcArgs("link_breakdown_repair_work_order")).toHaveLength(0);
    expect((audits()[0]!.meta as Record<string, unknown>).breakdownLinked).toBeNull();
  });

  it("an order drafted for a breakdown records the approval on that case, as the person, after 0737 approves it (D-RW78)", async () => {
    const CASE = "70000000-0000-4000-8000-0000000000d1";
    seed({
      orders: [order({ breakdown_id: CASE })],
      rpc: { link_breakdown_repair_work_order: { id: CASE, status: "shop_chosen", version: 6, linked: true } },
    });
    const res = await post(`/${ORDER}/approve`, "manager", { version: 3 });
    expect(res.status).toBe(200);
    expect(await res.json(), "the answer is the order's, unchanged").toEqual({ id: ORDER, status: "approved", version: 4 });
    expect(rec.rpcs().map((r) => r.fn).filter((f) => f !== "org_member_directory")).toEqual(["act_on_repair_work_order", "link_breakdown_repair_work_order"]);
    expect(rpcArgs("link_breakdown_repair_work_order")).toEqual([{ p_org: ORG, p_actor: MANAGER, p_id: CASE, p_repair_work_order: ORDER }]);
    expect((audits()[0]!.meta as Record<string, unknown>).breakdownLinked).toBe(true);
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("a refused or failed link leaves the approval standing: 200, and the audit says it was not linked (D-RW78)", async () => {
    const CASE = "70000000-0000-4000-8000-0000000000d1";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const answer of [{ error: { code: "BD003", message: "invalid_action: breakdown is closed" } }, { error: { code: "57014", message: "statement timeout" } }]) {
      seed({ orders: [order({ breakdown_id: CASE })], rpc: { link_breakdown_repair_work_order: answer } });
      const res = await post(`/${ORDER}/approve`, "manager", { version: 3 });
      expect(res.status).toBe(200);
      expect((audits()[0]!.meta as Record<string, unknown>).breakdownLinked).toBe(false);
    }
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("a refused approval never touches the case (D-RW78)", async () => {
    seed({ orders: [order({ breakdown_id: "70000000-0000-4000-8000-0000000000d1" })], rpc: { act_on_repair_work_order: { error: { code: "RW002", message: "conflict" } } } });
    expect((await post(`/${ORDER}/approve`, "manager", { version: 2 })).status).toBe(409);
    expect(rpcArgs("link_breakdown_repair_work_order")).toHaveLength(0);
  });

  it("needs a reason to reject, and passes it to the function", async () => {
    seed();
    expect((await post(`/${ORDER}/reject`, "manager", { version: 3, reason: " " })).status).toBe(400);
    expect(rpcArgs("act_on_repair_work_order")).toHaveLength(0);
    seed({ rpc: { act_on_repair_work_order: { id: ORDER, status: "rejected", version: 4 } } });
    expect((await post(`/${ORDER}/reject`, "manager", { version: 3, reason: "Tire is under warranty" })).status).toBe(200);
    expect(rpcArgs("act_on_repair_work_order")[0]).toMatchObject({ p_action: "rejected", p_payload: { reason: "Tire is under warranty" } });
  });

  it("turns 0737's SQLSTATEs into refusals in words: a stale screen is a 409 conflict, a closed order a 409", async () => {
    seed({ rpc: { act_on_repair_work_order: { error: { code: "RW002", message: "conflict: work order x is at version 4, expected 3" } } } });
    const stale = await post(`/${ORDER}/approve`, "manager", { version: 3 });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: { code: string } }).error.code).toBe("conflict");
    expect(audits()).toHaveLength(0);
    seed({ rpc: { act_on_repair_work_order: { error: { code: "RW001", message: "not_found: work order x does not exist" } } } });
    expect((await post(`/${ORDER}/approve`, "manager", { version: 3 })).status).toBe(404);
  });

  it("answers a malformed id with a 404, never a database cast error", async () => {
    seed();
    expect((await post("/not-an-id/approve", "manager", { version: 3 })).status).toBe(404);
    expect(rpcArgs("act_on_repair_work_order")).toHaveLength(0);
  });
});

describe("edit", () => {
  it("sends only the keys changed, in 0737's words", async () => {
    seed({ rpc: { act_on_repair_work_order: { id: ORDER, status: "awaiting_approval", version: 4 } } });
    const res = await patch(`/${ORDER}`, "manager", {
      version: 3,
      estimate: 380,
      jobLines: [{ componentFleetpalId: "cmp-1", description: "Replace left steer tire", amount: 380 }],
    });
    expect(res.status).toBe(200);
    expect(rpcArgs("act_on_repair_work_order")[0]).toMatchObject({
      p_action: "edited",
      p_payload: { estimate: 380, job_lines: [{ component_fleetpal_id: "cmp-1", description: "Replace left steer tire", amount: 380 }] },
    });
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("clears the store when the work moves to our own shop", async () => {
    seed({ rpc: { act_on_repair_work_order: { id: ORDER, status: "awaiting_approval", version: 4 } } });
    await patch(`/${ORDER}`, "manager", { version: 3, workPlace: "own_shop" });
    expect(rpcArgs("act_on_repair_work_order")[0]!.p_payload).toEqual({ work_place: "own_shop", fleetpal_vendor_location_id: null });
  });

  it("refuses a store that is not one of the carrier's repair stores, or is archived, before the function", async () => {
    seed();
    const unknown = await patch(`/${ORDER}`, "manager", { version: 3, workPlace: "vendor", fleetpalVendorLocationId: "fp-loc-elsewhere" });
    expect(unknown.status).toBe(422);
    const archived = await patch(`/${ORDER}`, "manager", { version: 3, fleetpalVendorLocationId: OLD_STORE });
    expect(archived.status).toBe(422);
    expect(rpcArgs("act_on_repair_work_order")).toHaveLength(0);
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("refuses an edit that changes nothing", async () => {
    seed();
    expect((await patch(`/${ORDER}`, "manager", { version: 3 })).status).toBe(400);
  });
});

describe("the doors other lanes write through", () => {
  it("draftRepairWorkOrder drafts as a worker run, in 0737's words, and checks the store first", async () => {
    seed({ rpc: { draft_repair_work_order: { id: ORDER, created: true, status: "awaiting_approval", version: 1 } } });
    const out = await draftRepairWorkOrder(rec.client as never, ORG, { runId: RUN }, {
      unit: { kind: "truck", id: TRUCK },
      workPlace: "vendor",
      fleetpalVendorLocationId: STORE,
      jobLines: [{ componentFleetpalId: "cmp-1", description: "Replace left steer tire", amount: 412.5 }],
      estimate: 412.5,
      source: "case",
      breakdownId: "40000000-0000-4000-8000-00000000000a",
      submit: true,
    });
    expect(out).toEqual({ id: ORDER, created: true, status: "awaiting_approval", version: 1 });
    expect(rpcArgs("draft_repair_work_order")[0]).toMatchObject({
      p_org: ORG,
      p_actor: null,
      p_run: RUN,
      p_input: { unit_kind: "truck", vehicle_id: TRUCK, trailer_id: null, work_place: "vendor", fleetpal_vendor_location_id: STORE, source: "case", submit: true },
    });
    expectOrgScoped(rec, ORG, EXEMPT);

    seed();
    const refused = await draftRepairWorkOrder(rec.client as never, ORG, { runId: RUN }, {
      unit: { kind: "truck", id: TRUCK },
      workPlace: "vendor",
      fleetpalVendorLocationId: "fp-loc-elsewhere",
      source: "case",
      breakdownId: "40000000-0000-4000-8000-00000000000a",
    });
    expect(refused).toMatchObject({ refused: true, code: "invalid" });
    expect(rpcArgs("draft_repair_work_order")).toHaveLength(0);
  });

  it("draftRepairWorkOrder answers the same bill's open order with created false", async () => {
    seed({ rpc: { draft_repair_work_order: { id: ORDER, created: false } } });
    const out = await draftRepairWorkOrder(rec.client as never, ORG, { runId: RUN }, {
      unit: { kind: "truck", id: TRUCK },
      source: "bill",
      bill: { invoiceNumber: "INV-1001", invoiceDate: "2026-12-01", amount: 412.5, sha256: "a".repeat(64), documentSourceId: "30000000-0000-4000-8000-00000000000a" },
    });
    expect(out).toEqual({ id: ORDER, created: false, status: null, version: null });
  });

  it("recordFleetpalIds records at the order's current version as the run, and maps a different id to fleetpal_conflict", async () => {
    seed({ rpc: { act_on_repair_work_order: { id: ORDER, status: "in_fleetpal", version: 5 } } });
    const out = await recordFleetpalIds(rec.client as never, ORG, RUN, ORDER, { workOrderId: "fp-wo-1", jobIds: { 0: "fp-job-1" } });
    expect(out).toEqual({ id: ORDER, status: "in_fleetpal", version: 5 });
    expect(rpcArgs("act_on_repair_work_order")[0]).toEqual({
      p_org: ORG,
      p_actor: null,
      p_run: RUN,
      p_id: ORDER,
      p_version: 3,
      p_action: "fleetpal_recorded",
      p_payload: { work_order_id: "fp-wo-1", job_ids: { "0": "fp-job-1" } },
    });
    expectOrgScoped(rec, ORG, EXEMPT);

    seed({ rpc: { act_on_repair_work_order: { error: { code: "RW006", message: "fleetpal_conflict: work order x already records a different FleetPal work_order_id" } } } });
    expect(await recordFleetpalIds(rec.client as never, ORG, RUN, ORDER, { workOrderId: "fp-wo-2" })).toMatchObject({ refused: true, code: "fleetpal_conflict" });
  });

  it("recordRepairOrderCompleted completes an in-FleetPal order at its current version as the run", async () => {
    seed({ orders: [order({ status: "in_fleetpal", fleetpal_work_order_id: "fp-wo-1" })], rpc: { act_on_repair_work_order: { id: ORDER, status: "completed", version: 4 } } });
    expect(await recordRepairOrderCompleted(rec.client as never, ORG, RUN, ORDER)).toEqual({ id: ORDER, status: "completed", version: 4, completed: true });
    expect(rpcArgs("act_on_repair_work_order")).toEqual([
      { p_org: ORG, p_actor: null, p_run: RUN, p_id: ORDER, p_version: 3, p_action: "completed", p_payload: {} },
    ]);
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("recordRepairOrderCompleted answers an order already completed as it is and writes nothing", async () => {
    seed({ orders: [order({ status: "completed", version: 4, fleetpal_work_order_id: "fp-wo-1" })] });
    expect(await recordRepairOrderCompleted(rec.client as never, ORG, RUN, ORDER)).toEqual({ id: ORDER, status: "completed", version: 4, completed: false });
    expect(rpcArgs("act_on_repair_work_order")).toEqual([]);
  });

  it("recordRepairOrderCompleted passes 0737's refusal through and reads another org's order as not found", async () => {
    seed({ rpc: { act_on_repair_work_order: { error: { code: "RW003", message: "invalid_action: completed not possible on work order approved" } } } });
    expect(await recordRepairOrderCompleted(rec.client as never, ORG, RUN, ORDER)).toMatchObject({ refused: true, code: "not_allowed" });
    seed({ orders: [order({ org_id: "0a1b2c3d-4e5f-4a6b-8c7d-000000000000" })] });
    expect(await recordRepairOrderCompleted(rec.client as never, ORG, RUN, ORDER)).toMatchObject({ refused: true, code: "not_found" });
  });

  it("checkRepairStore passes an empty store and our own shop through without reading", async () => {
    const read = vi.fn();
    expect(await checkRepairStore({} as never, ORG, null, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('"Can wait — FleetPal issue" (D-RW56)', () => {
  const CASE = "70000000-0000-4000-8000-00000000000a";
  const CLOSED = "70000000-0000-4000-8000-00000000000b";
  const APPROVED = "70000000-0000-4000-8000-00000000000c";
  const ISSUE = { name: "Left marker lamp out", description: "Driver reports the left side marker lamp is out.", priority: "LOW", component: "034-001-002", run_id: RUN };
  const caseRow = (id: string, status = "open") => ({ id, org_id: ORG, unit_kind: "truck", vehicle_id: TRUCK, trailer_id: null, status, version: 5 });
  const event = (id: string, kind: string, at: string) => ({ breakdown_id: id, org_id: ORG, kind, payload: kind === "issue_proposed" ? ISSUE : {}, created_at: at });
  const cases = [caseRow(CASE), caseRow(CLOSED, "closed"), caseRow(APPROVED)];
  const events = [
    event(CASE, "issue_proposed", "2026-12-10T14:00:00Z"),
    event(CLOSED, "issue_proposed", "2026-12-10T13:00:00Z"),
    event(APPROVED, "issue_proposed", "2026-12-10T12:00:00Z"),
    event(APPROVED, "issue_approved", "2026-12-10T12:30:00Z"),
  ];

  it("lists only the open case's unapproved proposal, its unit named and its words exactly as FleetPal will get them", async () => {
    seed({ cases, events });
    const res = await call("/can-wait", "auditor");
    expect(res.status).toBe(200);
    const body = (await res.json()) as RepairCanWaitListResponse;
    expect(body.issues).toEqual([
      {
        breakdownId: CASE,
        version: 5,
        unit: { kind: "truck", id: TRUCK, number: "702" },
        name: ISSUE.name,
        description: ISSUE.description,
        priority: "LOW",
        component: "034-001-002",
        proposedAt: "2026-12-10T14:00:00.000Z",
      },
    ]);
    expectOrgScoped(rec, ORG, EXEMPT);
    expect((await call("/can-wait", "driver")).status).toBe(403);
  });

  it("approving is the approver's act: refused to a viewer before 0753's door is called", async () => {
    seed({ cases, events });
    expect((await post(`/can-wait/${CASE}/approve`, "auditor", { version: 5 })).status).toBe(403);
    expect(rpcArgs("approve_breakdown_issue")).toHaveLength(0);
  });

  it("approves at the version the screen saw, as the person, and audits it on the breakdown", async () => {
    seed({ cases, events, rpc: { approve_breakdown_issue: { id: CASE, status: "open", version: 6 } } });
    const res = await post(`/can-wait/${CASE}/approve`, "manager", { version: 5 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: CASE, version: 6 });
    expect(rpcArgs("approve_breakdown_issue")).toEqual([{ p_org: ORG, p_actor: MANAGER, p_id: CASE, p_version: 5 }]);
    expect(audits()).toEqual([expect.objectContaining({ action: "breakdown.issue_approved", entity: "breakdowns", entity_id: CASE })]);
  });

  it("a stale version is 0753's BD002 (409); an issue that stopped waiting is BD003, said in this screen's words", async () => {
    seed({ rpc: { approve_breakdown_issue: { error: { code: "BD002", message: "conflict" } } } });
    expect((await post(`/can-wait/${CASE}/approve`, "manager", { version: 4 })).status).toBe(409);
    seed({ rpc: { approve_breakdown_issue: { error: { code: "BD003", message: "invalid_action" } } } });
    const res = await post(`/can-wait/${CASE}/approve`, "manager", { version: 5 });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain("no longer waiting");
    expect(audits()).toEqual([]);
    expect((await post("/can-wait/not-an-id/approve", "manager", { version: 5 })).status).toBe(404);
  });
});
