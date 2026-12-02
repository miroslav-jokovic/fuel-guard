import { beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { AuthContext } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * API-2b (INTEGRATION-API-PLAN D-API4, D-API16, D-API19, D-API20, D-API22): issuing, changing,
 * replacing and revoking tokens, and the ask → approve / decline flow — who may, under which gates,
 * what is written, and that the token is shown once and never stored.
 */

const ORG = "00000000-0000-4000-8000-00000000000a";
const ADMIN = "00000000-0000-4000-8000-0000000000a1";
const CLERK = "00000000-0000-4000-8000-0000000000c1";
const PERSON = "00000000-0000-4000-8000-0000000000b1";
const KEY = "00000000-0000-4000-8000-0000000000e1";
const REQ = "00000000-0000-4000-8000-0000000000f1";
const SYS = "00000000-0000-4000-8000-0000000000d1";

let rec: SupabaseRecorder;
let caller: AuthContext;
let stepUp = true;
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {}, verifyToken: async () => caller }) }));
vi.mock("../../../lib/stepUpToken.js", () => ({ STEP_UP_TOKEN_HEADER: "x-step-up", verifyStepUpToken: () => stepUp }));
// The module gate's own rule and cache are requireModule.test.ts's; here only its answer matters.
let apiAccess = true;
vi.mock("../../../middleware/requireModule.js", () => ({
  requireModule: () =>
    Object.assign(
      (_q: unknown, res: { status: (n: number) => { json: (b: unknown) => void } }, next: () => void) =>
        apiAccess ? next() : res.status(403).json({ error: { code: "module_disabled", message: "off" } }),
      { gateKind: "module" },
    ),
}));

const { apiKeysRouter } = await import("./apiKeysRoutes.js");
const { hashApiKey } = await import("../../../lib/apiKey.js");

const now = () => new Date().toISOString();
const keyRow = (over: Record<string, unknown> = {}) => ({
  id: KEY, org_id: ORG, kind: "system", acts_as_role: "dispatcher", membership_id: null, system_user_id: SYS, name: "Acme TMS",
  environment: "test", key_prefix: "s360_test_abcd", section_ceiling: { settings: "none" }, ip_allowlist: [], may_step_up: false,
  rate_limit_per_minute: 300, expires_at: "2099-01-01T00:00:00Z", created_at: now(), created_by: ADMIN, last_used_at: null,
  last_used_ip: null, revoked_at: null, revoked_reason: null, replaces_key_id: null, memberships: null, ...over,
});

/** Inserts echo their payload back with an id, as PostgREST's `.insert().select().single()` does. */
const echo = (id: string, base: () => Record<string, unknown>) => (q: RecordedQuery) =>
  q.write?.method === "insert" ? [{ ...base(), ...(q.write.payload as object), id }] : [base()];

function world(opts: { apiAccess?: boolean; key?: Record<string, unknown>; request?: Record<string, unknown>; member?: Record<string, unknown> | null; decideRows?: number } = {}) {
  rec = createSupabaseRecorder({
    tables: {
      api_keys: echo("00000000-0000-4000-8000-0000000000e2", () => keyRow(opts.key)),
      org_section_access: [{ role: "dispatcher", section: "billing", access: "view" }],
      user_section_access: [{ user_id: PERSON, section: "billing", access: "none" }],
      memberships: opts.member === null ? [] : [{ id: "m1", role: "dispatcher", suspended_at: null, ...opts.member }],
      user_profiles: [],
      audit_logs: [],
      api_key_usage_daily: [{ api_key_id: KEY, day: "2026-12-01", calls: 5, ok: 4, unauthorized: 0, forbidden: 1, rate_limited: 0 }],
      api_key_requests: (q: RecordedQuery) => {
        const row = { id: REQ, requested_by: CLERK, contact_name: null, contact_email: null, integration_name: "Acme", for_company: "Acme",
          purpose: "Sync loads to Acme's board", requested_role: "dispatcher", requested_ceiling: {}, environment: "test", status: "pending",
          decided_by: null, decided_at: null, decision_reason: null, api_key_id: null, created_at: now(), ...opts.request };
        if (q.write?.method === "insert") return [{ ...row, ...(q.write.payload as object) }];
        if (q.write?.method === "update") return (opts.decideRows ?? 1) === 0 ? [] : [{ id: REQ }];
        return [row];
      },
    },
    rpc: (fn) => (fn === "org_module_enabled" ? opts.apiAccess !== false : fn === "org_member_directory" ? [] : undefined),
    auth: { createUser: () => ({ data: { user: { id: SYS } }, error: null }) },
  });
}

async function call(method: string, path: string, body?: unknown) {
  const app = express();
  app.use(express.json());
  app.use("/api/api-keys", apiKeysRouter());
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/api-keys${path}`, {
      method,
      headers: { authorization: "Bearer jwt", "content-type": "application/json", "x-step-up": "ok" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
  } finally {
    await closeTestServer(server);
  }
}

const asAdmin = () => (caller = { userId: ADMIN, email: null, orgId: ORG, role: "admin", sections: null });
const asClerk = () => (caller = { userId: CLERK, email: null, orgId: ORG, role: "dispatcher", sections: null });
const SYSTEM_BODY = { for: { kind: "system", partnerName: "Acme Logistics", role: "dispatcher" }, settings: { name: "Acme TMS" } };

beforeEach(() => {
  apiAccess = true;
  stepUp = true;
  asAdmin();
  world();
});

describe("issuing a token (D-API19 path 1)", () => {
  it("an admin creates a partner token: a sign-in-disabled principal, no membership, the token shown once and only its hash stored", async () => {
    const res = await call("POST", "", SYSTEM_BODY);
    expect(res.status).toBe(201);
    const token = res.body.token as string;
    expect(token).toMatch(/^s360_test_/);
    const created = rec.authCalls.find((c) => c.fn === "createUser")!.args[0] as Record<string, unknown>;
    expect(created.ban_duration).toBeTruthy();
    expect(String(created.email)).toMatch(/@api\.silvicom\.invalid$/);
    expect(created.password).toBeUndefined();
    expect(rec.writtenRows("memberships")).toHaveLength(0);
    const stored = rec.writtenRows("api_keys")[0]!;
    expect(stored).toMatchObject({ kind: "system", system_user_id: SYS, membership_id: null, acts_as_role: "dispatcher", environment: "test" });
    expect(stored.key_hash).toBe(hashApiKey(token));
    expect(JSON.stringify(rec.queries.map((q) => q.write?.payload))).not.toContain(token);
    expect(rec.writtenRows("user_profiles")[0]).toMatchObject({ user_id: SYS, full_name: "Acme Logistics (API)" });
  });

  it("a partner starts without Settings unless the admin sends it (D-API16)", async () => {
    await call("POST", "", SYSTEM_BODY);
    expect(rec.writtenRows("api_keys")[0]!.section_ceiling).toEqual({ settings: "none" });
    world();
    await call("POST", "", { ...SYSTEM_BODY, settings: { name: "Acme", ceiling: { settings: "view" } } });
    expect(rec.writtenRows("api_keys")[0]!.section_ceiling).toEqual({ settings: "view" });
  });

  it("a personal token belongs to the member, in their own role", async () => {
    const res = await call("POST", "", { for: { kind: "personal", userId: PERSON }, settings: { name: "My script" } });
    expect(res.status).toBe(201);
    expect(rec.writtenRows("api_keys")[0]).toMatchObject({ kind: "personal", membership_id: "m1", system_user_id: null, acts_as_role: "dispatcher" });
    expect(rec.authCalls.find((c) => c.fn === "createUser")).toBeUndefined();
  });

  it("no token for a driver, a suspended member, or someone outside the org", async () => {
    world({ member: { role: "driver" } });
    expect((await call("POST", "", { for: { kind: "personal", userId: PERSON }, settings: { name: "x" } })).status).toBe(422);
    world({ member: { suspended_at: now() } });
    expect((await call("POST", "", { for: { kind: "personal", userId: PERSON }, settings: { name: "x" } })).status).toBe(409);
    world({ member: null });
    expect((await call("POST", "", { for: { kind: "personal", userId: PERSON }, settings: { name: "x" } })).status).toBe(404);
  });

  it("a partner token may not act as a driver, and expiry is at most a year", async () => {
    expect((await call("POST", "", { for: { kind: "system", partnerName: "A", role: "driver" }, settings: { name: "x" } })).status).toBe(400);
    expect((await call("POST", "", { ...SYSTEM_BODY, settings: { name: "x", expiresInDays: 400 } })).status).toBe(400);
  });

  it("a failed insert removes the principal it just created", async () => {
    rec = createSupabaseRecorder({
      tables: { api_keys: { data: null, error: { message: "boom" } }, user_profiles: [] },
      rpc: (fn) => (fn === "org_module_enabled" ? true : undefined),
      auth: { createUser: () => ({ data: { user: { id: SYS } }, error: null }) },
    });
    expect((await call("POST", "", SYSTEM_BODY)).status).toBe(500);
    expect(rec.authCalls.find((c) => c.fn === "deleteUser")?.args[0]).toBe(SYS);
  });

  it("writes one audit row naming the act, never the token", async () => {
    const res = await call("POST", "", SYSTEM_BODY);
    const audit = rec.writtenRows("audit_logs")[0]!;
    expect(audit).toMatchObject({ action: "api_key.created", entity: "api_keys", actor_id: ADMIN });
    expect(JSON.stringify(audit)).not.toContain(res.body.token);
  });
});

describe("who may (D-API2, D-API4)", () => {
  it("every write needs a fresh sign-in", async () => {
    stepUp = false;
    expect((await call("POST", "", SYSTEM_BODY)).body.error.code).toBe("step_up_required");
    expect((await call("POST", `/${KEY}/revoke`, { reason: "leaked" })).body.error.code).toBe("step_up_required");
  });

  it("only an admin manages tokens", async () => {
    asClerk();
    expect((await call("GET", "")).status).toBe(403);
    expect((await call("POST", "", SYSTEM_BODY)).status).toBe(403);
  });

  it("nothing works until Silvicom switches API access on", async () => {
    apiAccess = false;
    expect((await call("GET", "")).body.error.code).toBe("module_disabled");
  });

  it("every read and write is confined to the caller's org", async () => {
    await call("GET", "");
    await call("GET", "/usage");
    await call("POST", `/${KEY}/revoke`, { reason: "leaked" });
    expectOrgScoped(rec, ORG, { exempt: ["user_profiles"] }); // the principal's name row is keyed by its own new user id
  });
});

describe("changing, revoking and replacing (D-API20)", () => {
  it("lists tokens with their state", async () => {
    world({ key: { revoked_at: "2020-01-01T00:00:00Z" } });
    const res = await call("GET", "");
    expect(res.body.tokens[0]).toMatchObject({ id: KEY, status: "revoked", prefix: "s360_test_abcd" });
  });

  it("an edit changes only what was sent and is audited with before and after", async () => {
    const res = await call("PATCH", `/${KEY}`, { ceiling: { billing: "none" }, rateLimitPerMinute: 60 });
    expect(res.status).toBe(200);
    const upd = rec.forTable("api_keys").find((q) => q.write?.method === "update")!;
    expect(upd.write!.payload).toEqual({ section_ceiling: { billing: "none" }, rate_limit_per_minute: 60 });
    expect(rec.writtenRows("audit_logs")[0]).toMatchObject({ action: "api_key.updated" });
  });

  it("a stopped token cannot be edited", async () => {
    world({ key: { expires_at: "2020-01-01T00:00:00Z" } });
    expect((await call("PATCH", `/${KEY}`, { name: "x" })).status).toBe(409);
  });

  it("revoke stops it now, with the reason", async () => {
    const res = await call("POST", `/${KEY}/revoke`, { reason: "leaked in a ticket" });
    expect(res.status).toBe(200);
    const upd = rec.forTable("api_keys").find((q) => q.write?.method === "update")!.write!.payload as Record<string, string>;
    expect(Date.parse(upd.revoked_at!)).toBeLessThanOrEqual(Date.now());
    expect(upd).toMatchObject({ revoked_by: ADMIN, revoked_reason: "leaked in a ticket" });
  });

  it("revoking a stopped token is refused", async () => {
    world({ key: { revoked_at: "2020-01-01T00:00:00Z" } });
    expect((await call("POST", `/${KEY}/revoke`, { reason: "again" })).status).toBe(409);
  });

  it("replace issues a successor on the same principal and scopes, and stops the old one after the grace", async () => {
    const before = Date.now();
    const res = await call("POST", `/${KEY}/replace`, { graceHours: 24 });
    expect(res.status).toBe(201);
    const inserted = rec.writtenRows("api_keys")[0]!;
    expect(inserted).toMatchObject({ system_user_id: SYS, acts_as_role: "dispatcher", section_ceiling: { settings: "none" }, replaces_key_id: KEY });
    expect(rec.authCalls.find((c) => c.fn === "createUser")).toBeUndefined();
    const stop = rec.forTable("api_keys").find((q) => q.write?.method === "update")!.write!.payload as Record<string, string>;
    expect(Date.parse(stop.revoked_at!) - before).toBeGreaterThanOrEqual(24 * 3_600_000 - 5_000);
    expect(rec.writtenRows("audit_logs").map((r) => r.action)).toEqual(["api_key.replaced", "api_key.replacement_scheduled"]);
  });

  it("usage reads the org's days", async () => {
    const res = await call("GET", "/usage?days=7");
    expect(res.body.usage[0]).toMatchObject({ apiKeyId: KEY, calls: 5, forbidden: 1 });
  });
});

describe("asking and answering (D-API19)", () => {
  const ASK = { integrationName: "Acme TMS", forCompany: "Acme", purpose: "Sync delivered loads to Acme's board", role: "dispatcher", ceiling: { fuel: "none" } };

  it("an office member asks; the request records who and what", async () => {
    asClerk();
    const res = await call("POST", "/requests", ASK);
    expect(res.status).toBe(201);
    expect(rec.writtenRows("api_key_requests")[0]).toMatchObject({ requested_by: CLERK, requested_role: "dispatcher", requested_ceiling: { fuel: "none" } });
  });

  it("a member lists only their own asks; an admin lists all", async () => {
    asClerk();
    await call("GET", "/requests");
    expect(rec.forTable("api_key_requests")[0]!.filters()).toEqual(expect.arrayContaining([{ col: "requested_by", val: CLERK }]));
    asAdmin();
    world();
    await call("GET", "/requests");
    expect(rec.forTable("api_key_requests")[0]!.filters().some((f) => f.col === "requested_by")).toBe(false);
  });

  it("only an admin approves or declines", async () => {
    asClerk();
    expect((await call("POST", `/requests/${REQ}/approve`, SYSTEM_BODY)).status).toBe(403);
    expect((await call("POST", `/requests/${REQ}/decline`, { reason: "no" })).status).toBe(403);
  });

  it("approving issues the admin's chosen token and decides the request against it", async () => {
    const res = await call("POST", `/requests/${REQ}/approve`, SYSTEM_BODY);
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^s360_test_/);
    const upd = rec.forTable("api_key_requests").find((q) => q.write?.method === "update")!;
    expect(upd.write!.payload).toMatchObject({ status: "approved", decided_by: ADMIN, api_key_id: res.body.key.id });
    expect(upd.filters()).toEqual(expect.arrayContaining([{ col: "status", val: "pending" }]));
  });

  it("if someone else decided it meanwhile, the new token is revoked at once and the answer is 409", async () => {
    world({ decideRows: 0 });
    const res = await call("POST", `/requests/${REQ}/approve`, SYSTEM_BODY);
    expect(res.status).toBe(409);
    const stop = rec.forTable("api_keys").filter((q) => q.write?.method === "update");
    expect(stop).toHaveLength(1);
  });

  it("a decided request is not approved again", async () => {
    world({ request: { status: "declined" } });
    expect((await call("POST", `/requests/${REQ}/approve`, SYSTEM_BODY)).status).toBe(409);
    expect(rec.writtenRows("api_keys")).toHaveLength(0);
  });

  it("declining records the reason", async () => {
    const res = await call("POST", `/requests/${REQ}/decline`, { reason: "Use the McLeod feed instead" });
    expect(res.status).toBe(200);
    expect(rec.forTable("api_key_requests").find((q) => q.write)!.write!.payload).toMatchObject({ status: "declined", decision_reason: "Use the McLeod feed instead" });
  });

  it("the asker can withdraw only their own pending ask", async () => {
    asClerk();
    expect((await call("POST", `/requests/${REQ}/withdraw`)).status).toBe(200);
    const upd = rec.forTable("api_key_requests").find((q) => q.write)!;
    expect(upd.filters()).toEqual(expect.arrayContaining([{ col: "requested_by", val: CLERK }, { col: "status", val: "pending" }]));
  });
});

describe("the scope grid's ceiling (GET /access, D-API18)", () => {
  it("answers a role's reach in this org, by the rule the token is held to, with the org's own change applied", async () => {
    asClerk();
    const res = await call("GET", "/access?role=dispatcher");
    expect(res.status).toBe(200);
    expect(res.body.role).toBe("dispatcher");
    expect(res.body.access.billing).toBe("view");
    expect(res.body.access).not.toHaveProperty("admin");
    expectOrgScoped(rec, ORG);
  });

  it("an admin may ask about one member, whose own answers lower the role's; nobody else may", async () => {
    const res = await call("GET", `/access?role=dispatcher&userId=${PERSON}`);
    expect(res.status).toBe(200);
    expect(res.body.access.billing).toBe("none");
    expectOrgScoped(rec, ORG);
    asClerk();
    expect((await call("GET", `/access?role=dispatcher&userId=${PERSON}`)).status).toBe(403);
  });

  it("refuses a role a token may not act as", async () => {
    expect((await call("GET", "/access?role=driver")).status).toBe(400);
  });
});
