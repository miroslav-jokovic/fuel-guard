import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `/api/me/breakdowns` (DRIVER-APP-ENTERPRISE-PLAN S8a; Q-DA3 (a)) through the real `/api/me` mount. 0681's functions
 * are scripted (their matrix owns the rules); what this pins is which unit is the driver's, that the case is opened
 * as `driver_app`, that a report joining an open case is a note not a re-description, and that a resend writes nothing.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "11111111-2222-4333-8444-555555555555";
const TRUCK = "22222222-3333-4444-8555-666666666666";
const TRAILER = "44444444-5555-4666-8777-888888888888";
const CASE = "33333333-4444-4555-8666-777777777777";
const ACTION = "7b0b6f0e-3c8a-4a51-9f1e-2c2f3b0b9a11";

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

const openCase = (over: Record<string, unknown> = {}) => ({
  id: CASE, org_id: ORG, unit_kind: "truck", vehicle_id: TRUCK, trailer_id: null, status: "shop_chosen", opened_from: "list",
  problem_chips: [], problem_note: "office wrote this", version: 3, created_at: "2026-12-04T10:00:00Z", updated_at: "2026-12-04T10:00:00Z", ...over,
});

function seed(opts: { truck?: boolean; load?: boolean; cases?: unknown[]; events?: unknown[]; rpc?: Record<string, unknown> } = {}): void {
  rec = createSupabaseRecorder({
    tables: {
      drivers: [{ id: DRIVER, user_id: "u-driver", org_id: ORG }],
      vehicles: opts.truck === false ? [] : [{ id: TRUCK, unit_number: "1204", org_id: ORG, assigned_driver_id: DRIVER }],
      loads: opts.load === false ? [] : [{ id: "L1", ref: "9001", status: "in_transit", source: "tms", org_id: ORG, vehicle_id: TRUCK, trailer_id: TRAILER, trailers: { is_reefer: false, unit_number: "5309" } }],
      breakdowns: opts.cases ?? [],
      breakdown_events: opts.events ?? [],
      audit_logs: [],
    },
    rpc: { org_module_enabled: true, ...opts.rpc },
  });
  holder.client = rec.client;
}

const req = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${baseUrl}/api/me${path}`, {
    method,
    headers: { Authorization: "Bearer driver", "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const report = { action_id: ACTION, unit_kind: "truck", can_move: false, note: "coolant everywhere" };

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (): Promise<AuthContext> => ({ userId: "u-driver", email: "d@x.test", orgId: ORG, role: "driver" }) as AuthContext;
  await new Promise<void>((done) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
});
afterAll(async () => closeTestServer(server));

describe("GET /api/me/breakdowns/units (S8a)", () => {
  it("offers the driver's assigned truck and the trailer on its current load, with any open case", async () => {
    seed({ cases: [openCase()] });
    const r = await req("GET", "/breakdowns/units");
    expect([r.status, r.body]).toEqual([200, {
      truck: { id: TRUCK, unitNumber: "1204", openStatus: "shop_chosen" },
      trailer: { id: TRAILER, unitNumber: "5309", openStatus: null },
    }]);
    expectOrgScoped(rec, ORG);
  });

  it("offers no trailer when the truck hauls no load, and nothing when no truck is assigned", async () => {
    seed({ load: false });
    expect((await req("GET", "/breakdowns/units")).body.trailer).toBeNull();
    seed({ truck: false });
    expect((await req("GET", "/breakdowns/units")).body).toEqual({ truck: null, trailer: null });
  });

  it("is dark while Breakdowns is off", async () => {
    seed({ rpc: { org_module_enabled: false } });
    expect((await req("GET", "/breakdowns/units")).status).toBe(403);
  });
});

describe("POST /api/me/breakdowns (S8a)", () => {
  it("opens a case for the driver's own truck as driver_app, then describes it once, keyed by the outbox id", async () => {
    seed({ rpc: { open_breakdown: { id: CASE, created: true }, act_on_breakdown: { id: CASE, status: "open", version: 2 } } });
    const r = await req("POST", "/breakdowns", report);
    expect([r.status, r.body]).toEqual([201, { outcome: "opened" }]);
    const open = rec.rpcs().find((c) => c.fn === "open_breakdown")!.args as Record<string, unknown>;
    expect(open).toMatchObject({ p_org: ORG, p_actor: "u-driver", p_input: { unit_kind: "truck", vehicle_id: TRUCK, opened_from: "driver_app" } });
    const act = rec.rpcs().find((c) => c.fn === "act_on_breakdown")!.args as Record<string, unknown>;
    expect(act).toMatchObject({ p_version: 1, p_action: "described", p_payload: { action_id: ACTION, can_move: false, note: "coolant everywhere" } });
    const audit = JSON.stringify(rec.writtenRows("audit_logs"));
    expect(audit).toContain("roadrepair.breakdown_reported_by_driver");
    expect(audit).not.toContain("coolant");
  });

  it("joins the unit's open case with a note at its version — never re-describing what the office wrote", async () => {
    seed({ cases: [openCase()], rpc: { open_breakdown: { id: CASE, created: false }, act_on_breakdown: { id: CASE, status: "shop_chosen", version: 4 } } });
    const r = await req("POST", "/breakdowns", report);
    expect([r.status, r.body]).toEqual([200, { outcome: "added_to_open_case" }]);
    const act = rec.rpcs().find((c) => c.fn === "act_on_breakdown")!.args as Record<string, unknown>;
    expect(act).toMatchObject({ p_version: 3, p_action: "note" });
    expect(String((act.p_payload as { note: string }).note)).toContain("cannot move");
  });

  it("a resend finds its own event and writes nothing", async () => {
    seed({
      cases: [openCase()],
      events: [{ id: "e9", org_id: ORG, breakdown_id: CASE, kind: "note", from_status: "shop_chosen", to_status: "shop_chosen", payload: { action_id: ACTION }, actor_id: "u-driver", created_at: "2026-12-04T11:00:00Z" }],
      rpc: { open_breakdown: { id: CASE, created: false } },
    });
    const r = await req("POST", "/breakdowns", report);
    expect([r.status, r.body]).toEqual([200, { outcome: "replayed" }]);
    expect(rec.rpcs().some((c) => c.fn === "act_on_breakdown")).toBe(false);
    expect(rec.writtenRows("audit_logs")).toEqual([]);
  });

  it("refuses a trailer report when the truck hauls no load, before any case is touched", async () => {
    seed({ load: false });
    const r = await req("POST", "/breakdowns", { ...report, unit_kind: "trailer" });
    expect([r.status, (r.body.error as { code: string }).code]).toEqual([409, "no_unit"]);
    expect(rec.rpcs().some((c) => c.fn === "open_breakdown")).toBe(false);
  });
});
