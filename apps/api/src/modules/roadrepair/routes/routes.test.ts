import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import type { UserRole } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `/api/breakdowns` (REPAIR-SEARCH-PLAN RS5b) through the shipped gates — only `requireAuth` is replaced.
 * The promises: the module switch closes everything; a dispatcher AND a maintenance manager both act, an
 * auditor reads and changes nothing, a driver sees nothing (D-IRS6, from the section matrix); a new case is
 * placed where Samsara last saw the unit, its trailer through the paired truck; an act names its person and
 * the version it saw, and 0675's refusals come back as answers, not 500s; a shop block is audited.
 */
const ORG = "00000000-0000-4000-8000-0000000000aa";
const ORG_OFF = "00000000-0000-4000-8000-0000000000ab";
const USER = "00000000-0000-4000-8000-000000000031";
const TRUCK = "00000000-0000-4000-8000-0000000000b1";
const TRAILER = "00000000-0000-4000-8000-0000000000b2";
const CASE = "00000000-0000-4000-8000-0000000000c1";
const SHOP = "00000000-0000-4000-8000-0000000000d1";

let rec: SupabaseRecorder;
let orgId = ORG;
let rpcAnswers: Record<string, unknown> = {};
let caseRow: Record<string, unknown> | null = null;
let positions: Record<string, unknown>[] = [];
const audit = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));
vi.mock("../../../lib/audit.js", () => ({ writeAudit: audit }));
vi.mock("../../../middleware/auth.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../middleware/auth.js")>();
  return {
    ...real,
    requireAuth: (req: Request, _res: Response, next: NextFunction) => {
      req.auth = { userId: USER, orgId, role: req.header("x-role") as UserRole, email: "t@example.test", sections: null } as never;
      next();
    },
  };
});

const { breakdownsRouter } = await import("./index.js");

const CASE_ROW = {
  id: CASE, org_id: ORG, unit_kind: "truck", vehicle_id: TRUCK, trailer_id: null, opened_from: "unit_page", follow_up_id: null,
  problem_chips: [], problem_note: null, can_move: null, loaded: null, hazmat: null, reefer_running: null,
  origin_lat: null, origin_lng: null, origin_source: null, origin_at: null, status: "open", chosen_shop_id: null,
  fleetpal_work_order_id: null, close_reason: null, closed_at: null, version: 1,
  created_at: "2026-11-30T20:00:00Z", updated_at: "2026-11-30T20:00:00Z",
};

beforeEach(() => {
  orgId = ORG;
  audit.mockClear();
  caseRow = { ...CASE_ROW };
  positions = [{ vehicle_id: TRUCK, lat: 41.52, lng: -88.08, sampled_at: new Date(Date.now() - 60_000).toISOString(), org_id: ORG }];
  rpcAnswers = {
    org_module_enabled: (args: { p_org: string }) => args.p_org === ORG,
    open_breakdown: () => ({ id: CASE, created: true }),
    act_on_breakdown: (args: { p_action: string; p_payload: Record<string, unknown> }) => {
      if (args.p_action === "located" && caseRow) {
        caseRow = { ...caseRow, origin_lat: args.p_payload.lat, origin_lng: args.p_payload.lng, origin_source: args.p_payload.source, origin_at: args.p_payload.at, version: 2 };
      }
      return { id: CASE, status: "open", version: 2 };
    },
  };
  rec = createSupabaseRecorder({
    tables: {
      breakdowns: () => ({ data: caseRow ? [caseRow] : [], error: null, count: caseRow ? 1 : 0 }),
      breakdown_events: () => ({ data: [], error: null }),
      vehicle_positions: () => ({ data: positions, error: null }),
      vehicles: () => ({ data: [{ id: TRUCK, unit_number: "1234", vin: null, plate: null }], error: null }),
      trailers: () => ({ data: [{ id: TRAILER, unit_number: "T-9", vin: null, plate: null, is_reefer: true, trailer_type: "reefer", assigned_vehicle_id: TRUCK }], error: null }),
      repair_shops: () => ({ data: [{ id: SHOP, display_name: "KNI Truck Repair", blocked: false, lat: null, lng: null, location_source: null }], error: null }),
    },
    rpc: (fn: string, args: unknown) => {
      const a = rpcAnswers[fn];
      return typeof a === "function" ? (a as (x: unknown) => unknown)(args) : a;
    },
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads the JSON answer by field
async function call(role: UserRole, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const app = express();
  app.use(express.json());
  app.use("/api/breakdowns", breakdownsRouter());
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, headers: { "content-type": "application/json", "x-role": role }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  } finally {
    await closeTestServer(server);
  }
}

const rpcCalls = (fn: string) => rec.rpcs().filter((c) => c.fn === fn).map((c) => c.args as Record<string, unknown>);

describe("who", () => {
  it("⚠ with the roadrepair module off, every route answers 403 module_disabled", async () => {
    orgId = ORG_OFF;
    const r = await call("admin", "GET", "/api/breakdowns");
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("module_disabled");
  });
  it.each(["dispatcher", "fleet_manager", "technician", "admin"] as UserRole[])("%s may open a case (manage on dispatch or maintenance)", async (role) => {
    const r = await call(role, "POST", "/api/breakdowns", { unitKind: "truck", vehicleId: TRUCK, openedFrom: "unit_page" });
    expect(r.status).toBe(201);
  });
  it("⚠ an auditor reads but cannot open or act", async () => {
    expect((await call("auditor", "GET", "/api/breakdowns")).status).toBe(200);
    expect((await call("auditor", "POST", "/api/breakdowns", { unitKind: "truck", vehicleId: TRUCK })).status).toBe(403);
    expect((await call("auditor", "POST", `/api/breakdowns/${CASE}/actions`, { action: "note", version: 1, note: "x" })).status).toBe(403);
    expect(rpcCalls("open_breakdown")).toEqual([]);
  });
  it.each(["driver", "recruiter", "safety_manager"] as UserRole[])("%s sees nothing (no dispatch or maintenance section)", async (role) => {
    expect((await call(role, "GET", "/api/breakdowns")).status).toBe(403);
  });
});

describe("opening", () => {
  it("opens with the caller as the person and the tenant from the session, then places it from Samsara", async () => {
    const r = await call("dispatcher", "POST", "/api/breakdowns", { unitKind: "truck", vehicleId: TRUCK, openedFrom: "unit_page" });
    expect(r.status).toBe(201);
    expect(rpcCalls("open_breakdown")[0]).toMatchObject({ p_org: ORG, p_actor: USER, p_input: { unit_kind: "truck", vehicle_id: TRUCK, opened_from: "unit_page" } });
    const located = rpcCalls("act_on_breakdown").find((a) => a.p_action === "located");
    expect(located).toMatchObject({ p_org: ORG, p_actor: USER, p_id: CASE, p_version: 1, p_payload: { lat: 41.52, lng: -88.08, source: "samsara_stored" } });
    expect(r.json.breakdown).toMatchObject({ unitNumber: "1234", origin: { lat: 41.52, source: "samsara_stored", stale: false } });
    expectOrgScoped(rec, ORG);
  });
  it("a trailer is placed where its paired truck is", async () => {
    caseRow = { ...CASE_ROW, unit_kind: "trailer", vehicle_id: null, trailer_id: TRAILER };
    await call("dispatcher", "POST", "/api/breakdowns", { unitKind: "trailer", trailerId: TRAILER });
    expect(rpcCalls("act_on_breakdown").find((a) => a.p_action === "located")).toMatchObject({ p_payload: { lat: 41.52, source: "samsara_stored" } });
  });
  it("no position → the case still opens, unplaced, for a person to set", async () => {
    positions = [];
    const r = await call("dispatcher", "POST", "/api/breakdowns", { unitKind: "truck", vehicleId: TRUCK });
    expect(r.status).toBe(201);
    expect(r.json.breakdown.origin).toBeNull();
    expect(rpcCalls("act_on_breakdown")).toEqual([]);
  });
  it("opening again lands on the open case with 200, not 201", async () => {
    rpcAnswers.open_breakdown = () => ({ id: CASE, created: false });
    caseRow = { ...CASE_ROW, origin_lat: 41, origin_lng: -88, origin_source: "manual", origin_at: "2026-11-30T20:00:00Z" };
    const r = await call("dispatcher", "POST", "/api/breakdowns", { unitKind: "truck", vehicleId: TRUCK });
    expect(r.status).toBe(200);
    expect(r.json.created).toBe(false);
    expect(rpcCalls("act_on_breakdown")).toEqual([]);
  });
  it("⚠ another org's truck comes back as 404, not a 500 (BD001)", async () => {
    rpcAnswers.open_breakdown = { error: { code: "BD001", message: "not_found" } };
    const r = await call("dispatcher", "POST", "/api/breakdowns", { unitKind: "truck", vehicleId: TRUCK });
    expect(r.status).toBe(404);
  });
  it("a malformed body is refused before the database is asked", async () => {
    expect((await call("dispatcher", "POST", "/api/breakdowns", { unitKind: "truck" })).status).toBe(400);
    expect(rpcCalls("open_breakdown")).toEqual([]);
  });
});

describe("acting", () => {
  it("passes the action, the version the screen saw, and the payload in 0675's words", async () => {
    await call("fleet_manager", "POST", `/api/breakdowns/${CASE}/actions`, { action: "described", version: 4, chips: ["brakes"], canMove: false, reeferRunning: true });
    expect(rpcCalls("act_on_breakdown")[0]).toMatchObject({
      p_org: ORG, p_actor: USER, p_id: CASE, p_version: 4, p_action: "described",
      p_payload: { chips: ["brakes"], can_move: false, reefer_running: true, loaded: null },
    });
  });
  it("⚠ a person's location is always 'manual' — the body cannot claim Samsara", async () => {
    await call("dispatcher", "POST", `/api/breakdowns/${CASE}/actions`, { action: "located", version: 2, lat: 41, lng: -88, source: "samsara_live" });
    expect(rpcCalls("act_on_breakdown")[0]!.p_payload).toMatchObject({ source: "manual" });
  });
  it("a stale version is 409 and an illegal move is 422", async () => {
    rpcAnswers.act_on_breakdown = { error: { code: "BD002", message: "conflict" } };
    expect((await call("dispatcher", "POST", `/api/breakdowns/${CASE}/actions`, { action: "note", version: 1, note: "x" })).status).toBe(409);
    rpcAnswers.act_on_breakdown = { error: { code: "BD003", message: "invalid" } };
    expect((await call("dispatcher", "POST", `/api/breakdowns/${CASE}/actions`, { action: "sent_to_driver", version: 1, channel: "copied" })).status).toBe(422);
  });
});

describe("reading", () => {
  it("lists open cases by default, paged, org-scoped, with unit numbers", async () => {
    const r = await call("dispatcher", "GET", "/api/breakdowns");
    expect(r.status).toBe(200);
    expect(r.json.rows[0]).toMatchObject({ id: CASE, unitNumber: "1234", status: "open" });
    const q = rec.forTable("breakdowns")[0]!;
    expect(q.ops.some((o) => o.method === "neq" && o.args[0] === "status" && o.args[1] === "closed")).toBe(true);
    expect(q.ops.some((o) => o.method === "range")).toBe(true);
    expectOrgScoped(rec, ORG);
  });
  it("an unknown id is 404", async () => {
    caseRow = null;
    expect((await call("dispatcher", "GET", `/api/breakdowns/${CASE}`)).status).toBe(404);
    expect((await call("dispatcher", "GET", "/api/breakdowns/not-an-id")).status).toBe(404);
  });
});

describe("shop edits", () => {
  it("a block needs a reason, is written org-scoped, clears preferred, and is audited", async () => {
    expect((await call("fleet_manager", "PATCH", `/api/breakdowns/shops/${SHOP}`, { edit: "block" })).status).toBe(400);
    const r = await call("fleet_manager", "PATCH", `/api/breakdowns/shops/${SHOP}`, { edit: "block", reason: "charged for work not done" });
    expect(r.status).toBe(200);
    expect(rec.writtenRows("repair_shops")[0]).toMatchObject({ blocked: true, blocked_reason: "charged for work not done", preferred: false });
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ orgId: ORG, actorId: USER, action: "repair_shop.block", entityId: SHOP }));
    expectOrgScoped(rec, ORG);
  });
  it("a staff pin is exact and says it came from a person", async () => {
    await call("dispatcher", "PATCH", `/api/breakdowns/shops/${SHOP}`, { edit: "pin", lat: 41.8861, lng: -87.8512 });
    expect(rec.writtenRows("repair_shops")[0]).toMatchObject({ lat: 41.8861, lng: -87.8512, location_precision: "exact", location_source: "staff" });
  });
  it("⚠ an auditor cannot edit a shop", async () => {
    expect((await call("auditor", "PATCH", `/api/breakdowns/shops/${SHOP}`, { edit: "unblock" })).status).toBe(403);
    expect(audit).not.toHaveBeenCalled();
  });
});
