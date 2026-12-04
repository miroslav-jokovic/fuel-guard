import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext, UserRole } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `/api/breakdowns` (REPAIR-SEARCH-PLAN RS5b) through the real app. 0681's functions own the rules and have their
 * matrix (`supabase/tests/breakdowns.test.mjs`); what this pins is the door: the module switch, D-IRS6's sections,
 * org-scoped reads, the SQLSTATE → answer map, and an audit row that carries no free text.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const TRUCK = "22222222-3333-4444-8555-666666666666";
const CASE = "33333333-4444-4555-8666-777777777777";

const ROW = {
  id: CASE, org_id: ORG, unit_kind: "truck", vehicle_id: TRUCK, trailer_id: null, status: "open", opened_from: "list",
  problem_chips: [], problem_note: "smoke from the right side", can_move: null, loaded: true, hazmat: null,
  reefer_running: null, origin_lat: null, origin_lng: null, origin_source: null, origin_at: null, chosen_shop_id: null,
  fleetpal_work_order_id: null, close_reason: null, closed_at: null, version: 1,
  created_at: "2026-12-04T10:00:00Z", updated_at: "2026-12-04T10:00:00Z",
};

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

function seed(opts: { module?: boolean; rpc?: Record<string, unknown> } = {}): void {
  rec = createSupabaseRecorder({
    tables: {
      breakdowns: [ROW],
      breakdown_events: [{ id: "e1", org_id: ORG, breakdown_id: CASE, kind: "opened", from_status: null, to_status: "open", payload: {}, actor_id: "u-dispatcher", created_at: "2026-12-04T10:00:00Z" }],
      audit_logs: [],
    },
    rpc: { org_module_enabled: opts.module ?? true, ...opts.rpc },
  });
  holder.client = rec.client;
}

const call = async (role: UserRole, method: string, path: string, body?: unknown) => {
  const res = await fetch(`${baseUrl}/api/breakdowns${path}`, {
    method,
    headers: { Authorization: `Bearer ${role}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (t: string): Promise<AuthContext> =>
    ({ userId: `u-${t}`, email: `${t}@x.test`, orgId: ORG, role: t as UserRole }) as AuthContext;
  await new Promise<void>((done) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
});
afterAll(async () => closeTestServer(server));

describe("/api/breakdowns (RS5b)", () => {
  it("answers module_disabled while roadrepair is off — the routes ship dark", async () => {
    seed({ module: false });
    const r = await call("dispatcher", "GET", "/");
    expect([r.status, (r.body.error as { code: string }).code]).toEqual([403, "module_disabled"]);
  });

  it("lists and reads the org's cases for Dispatch or Maintenance viewers, org-scoped", async () => {
    seed();
    const list = await call("technician", "GET", "/?state=open");
    expect(list.status).toBe(200);
    expect((list.body.breakdowns as Array<{ id: string }>).map((b) => b.id)).toEqual([CASE]);
    const one = await call("auditor", "GET", `/${CASE}`);
    expect([one.status, (one.body.events as unknown[]).length, one.body.problemNote]).toEqual([200, 1, "smoke from the right side"]);
    expectOrgScoped(rec, ORG);
  });

  it("refuses a role holding neither section (D-IRS6)", async () => {
    seed();
    expect((await call("safety_manager", "GET", "/")).status).toBe(403);
    expect((await call("accountant", "POST", "/", { unit_kind: "truck", vehicle_id: TRUCK, opened_from: "list" })).status).toBe(403);
  });

  it("opens a case through open_breakdown and audits the opening, not a landing on the unit's open case", async () => {
    seed({ rpc: { open_breakdown: { id: CASE, created: true } } });
    const r = await call("dispatcher", "POST", "/", { unit_kind: "truck", vehicle_id: TRUCK, opened_from: "unit_page" });
    expect([r.status, r.body]).toEqual([201, { id: CASE, created: true }]);
    const args = rec.rpcs().find((c) => c.fn === "open_breakdown")!.args as Record<string, unknown>;
    expect(args).toMatchObject({ p_org: ORG, p_actor: "u-dispatcher", p_input: { opened_from: "unit_page", vehicle_id: TRUCK } });
    expect(JSON.stringify(rec.writtenRows("audit_logs"))).toContain("roadrepair.breakdown_opened");

    seed({ rpc: { open_breakdown: { id: CASE, created: false } } });
    const again = await call("dispatcher", "POST", "/", { unit_kind: "truck", vehicle_id: TRUCK, opened_from: "list" });
    expect([again.status, rec.writtenRows("audit_logs")]).toEqual([200, []]);
  });

  it("an office caller cannot claim the driver app opened it", async () => {
    seed();
    const r = await call("dispatcher", "POST", "/", { unit_kind: "truck", vehicle_id: TRUCK, opened_from: "driver_app" });
    expect(r.status).toBe(400);
    expect(rec.rpcs().some((c) => c.fn === "open_breakdown")).toBe(false);
  });

  it("acts through act_on_breakdown; the audit names the act, never the note", async () => {
    seed({ rpc: { act_on_breakdown: { id: CASE, status: "open", version: 2 } } });
    const r = await call("fleet_manager", "POST", `/${CASE}/acts`, { version: 1, action: "note", payload: { note: "driver says coolant" } });
    expect([r.status, r.body]).toEqual([200, { id: CASE, status: "open", version: 2 }]);
    const audit = JSON.stringify(rec.writtenRows("audit_logs"));
    expect(audit).toContain("roadrepair.breakdown_acted");
    expect(audit).not.toContain("coolant");
  });

  it.each([
    ["BD001", 404, "not_found"],
    ["BD002", 409, "conflict"],
    ["BD003", 409, "invalid_action"],
    ["BD004", 422, "missing_value"],
  ])("turns %s into %i %s, with no audit", async (sqlstate, status, code) => {
    seed({ rpc: { act_on_breakdown: { error: { code: sqlstate, message: "refused" } } } });
    const r = await call("dispatcher", "POST", `/${CASE}/acts`, { version: 1, action: "closed", payload: {} });
    expect([r.status, (r.body.error as { code: string }).code]).toEqual([status, code]);
    expect(rec.writtenRows("audit_logs")).toEqual([]);
  });
});
