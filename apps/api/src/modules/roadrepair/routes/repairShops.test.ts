import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext, UserRole } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `POST /api/repair-shops/:id/claims` (REPAIR-SEARCH-PLAN §7.4; audit ruling Q3) through the real app. 0673's
 * `record_repair_shop_claims` and its CHECKs own the rules and have their matrix (`supabase/tests/repair-shops.test.mjs`);
 * this pins the door: the module switch, D-IRS6's sections, the person and tenant from the session, the expiry the
 * writer sets, RS002 → 404, and an audit that carries the claims but never the note.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SHOP = "44444444-5555-4666-8777-888888888888";

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

function seed(opts: { module?: boolean; rpc?: Record<string, unknown> } = {}): void {
  rec = createSupabaseRecorder({
    tables: { audit_logs: [] },
    rpc: { org_module_enabled: opts.module ?? true, record_repair_shop_claims: 2, ...opts.rpc },
  });
  holder.client = rec.client;
}

const call = async (role: UserRole, body: unknown, shop = SHOP) => {
  const res = await fetch(`${baseUrl}/api/repair-shops/${shop}/claims`, {
    method: "POST",
    headers: { Authorization: `Bearer ${role}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const rows = () => (rec.rpcs().find((c) => c.fn === "record_repair_shop_claims")?.args as { p_org: string; p_actor: string; p_rows: Record<string, unknown>[] } | undefined);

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

const CALL = {
  source: "call",
  note: "said two bays free, about an hour",
  observedAt: "2026-12-09T15:00:00Z",
  claims: [
    { claim: "can_do", chip: "brakes", value: true },
    { claim: "available_now", value: true },
  ],
};

describe("POST /api/repair-shops/:id/claims (RS7 §7.4)", () => {
  it("answers module_disabled while roadrepair is off", async () => {
    seed({ module: false });
    const r = await call("dispatcher", CALL);
    expect([r.status, (r.body.error as { code: string }).code]).toEqual([403, "module_disabled"]);
  });

  it("refuses a role without manage on Dispatch or Maintenance (D-IRS6)", async () => {
    seed();
    expect((await call("accountant", CALL)).status).toBe(403);
    expect(rec.rpcs().some((c) => c.fn === "record_repair_shop_claims")).toBe(false);
  });

  it("records through 0673's door with the session's org and person, and an available-now that expires in two hours", async () => {
    seed();
    const r = await call("dispatcher", CALL);
    expect([r.status, r.body]).toEqual([201, { written: 2 }]);
    const args = rows()!;
    expect([args.p_org, args.p_actor]).toEqual([ORG, "u-dispatcher"]);
    expect(args.p_rows).toEqual([
      { shop_id: SHOP, claim: "can_do", chip: "brakes", value: true, source: "call", note: CALL.note, observed_at: "2026-12-09T15:00:00.000Z", expires_at: null },
      { shop_id: SHOP, claim: "available_now", chip: null, value: true, source: "call", note: CALL.note, observed_at: "2026-12-09T15:00:00.000Z", expires_at: "2026-12-09T17:00:00.000Z" },
    ]);
    const audit = JSON.stringify(rec.writtenRows("audit_logs"));
    expect(audit).toContain("roadrepair.shop_claims_recorded");
    expect(audit).toContain("can_do:brakes=true");
    expect(audit).not.toContain("bays");
  });

  it("a shop outside the org is not found, with no audit", async () => {
    seed({ rpc: { record_repair_shop_claims: { error: { code: "RS002", message: "outside" } } } });
    const r = await call("fleet_manager", CALL);
    expect([r.status, (r.body.error as { code: string }).code]).toEqual([404, "not_found"]);
    expect(rec.writtenRows("audit_logs")).toEqual([]);
  });

  it.each([
    ["a can_do without a chip", { ...CALL, claims: [{ claim: "can_do", value: true }] }],
    ["a chip on another claim", { ...CALL, claims: [{ claim: "hazmat_ok", chip: "brakes", value: true }] }],
    ["a chip that is not one", { ...CALL, claims: [{ claim: "can_do", chip: "wipers", value: true }] }],
    ["a claim 0673 does not know", { ...CALL, claims: [{ claim: "friendly", value: true }] }],
    ["the system's source", { ...CALL, source: "repair_feedback" }],
    ["the person in the payload", { ...CALL, recordedBy: "u-someone-else" }],
    ["the same claim twice", { ...CALL, claims: [{ claim: "closed", value: true }, { claim: "closed", value: false }] }],
    ["no claim at all", { ...CALL, claims: [] }],
  ])("refuses %s before the database is asked", async (_name, body) => {
    seed();
    expect((await call("dispatcher", body)).status).toBe(400);
    expect(rec.rpcs().some((c) => c.fn === "record_repair_shop_claims")).toBe(false);
  });

  it("refuses a call dated in the future and a malformed shop id", async () => {
    seed();
    const future = await call("dispatcher", { ...CALL, observedAt: "2099-01-01T00:00:00Z" });
    expect([future.status, (future.body.error as { code: string }).code]).toEqual([422, "observed_in_future"]);
    expect((await call("dispatcher", CALL, "not-a-uuid")).status).toBe(404);
    expect(rec.rpcs().some((c) => c.fn === "record_repair_shop_claims")).toBe(false);
  });
});
