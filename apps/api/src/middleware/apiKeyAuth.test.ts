import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../testing/supabaseRecorder.js";
import { closeTestServer } from "../testing/httpServer.js";

/**
 * API-2a (INTEGRATION-API-PLAN D-API1/D-API2/D-API5/D-API7/D-API18): an API token is let in as the
 * member it belongs to, answered by the SAME gates a person is, narrowed by its scopes, refused at
 * role gates when narrowed, refused on step-up unless allowed, limited per token, counted per day,
 * and named on every audit row it causes.
 */

const ORG = "00000000-0000-4000-8000-00000000000a";
const USER = "00000000-0000-4000-8000-000000000002";
const KEY = "00000000-0000-4000-8000-0000000000k1".replace("k", "c");

let rec: SupabaseRecorder;
vi.mock("../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));

const { requireAuth, requireAuthOverLimit, requireRole, requireSection } = await import("./auth.js");
const { requireFreshAuth } = await import("./requireFreshAuth.js");
const { resetApiTokenLimit } = await import("./apiKeyAuth.js");
const { generateApiKey } = await import("../lib/apiKey.js");
const { writeAudit } = await import("../lib/audit.js");
const { resetApiKeyCache, resetApiKeyUsage, flushApiKeyUsage, forgetApiKey } = await import("../modules/org/index.js");

const { token: TOKEN } = generateApiKey("test"); // vitest runs with NODE_ENV=test → this host is "test"
const { token: LIVE } = generateApiKey("live");

interface KeyState {
  role?: string;
  acts_as_role?: string;
  ceiling?: Record<string, string>;
  revoked?: boolean;
  expired?: boolean;
  suspended?: boolean;
  member?: boolean;
  ip?: string[];
  mayStepUp?: boolean;
  limit?: number;
  apiAccess?: boolean;
  roleOverrides?: Array<{ role: string; section: string; access: string }>;
  /** A system token's own principal (D-API22, 0683): no membership. */
  systemUser?: string | null;
  /** A scheduled stop (Replace grace, 0683). */
  revokedAt?: string;
}

function world(k: KeyState = {}): SupabaseRecorder {
  const role = k.role ?? "admin";
  return createSupabaseRecorder({
    tables: {
      api_keys: [
        {
          id: KEY,
          org_id: ORG,
          kind: "system",
          acts_as_role: k.acts_as_role ?? role,
          section_ceiling: k.ceiling ?? {},
          ip_allowlist: k.ip ?? [],
          may_step_up: k.mayStepUp ?? false,
          rate_limit_per_minute: k.limit ?? 300,
          expires_at: k.expired ? "2020-01-01T00:00:00Z" : "2099-01-01T00:00:00Z",
          revoked_at: k.revokedAt ?? (k.revoked ? "2026-12-01T00:00:00Z" : null),
          system_user_id: k.systemUser ?? null,
          memberships: k.member === false || k.systemUser !== undefined ? null : { user_id: USER, org_id: ORG, role, suspended_at: k.suspended ? "2026-11-30T00:00:00Z" : null },
        },
      ],
      org_section_access: k.roleOverrides ?? [],
      user_section_access: [],
      audit_logs: [],
    },
    rpc: (fn) => (fn === "org_module_enabled" ? k.apiAccess !== false : undefined),
  });
}

// The response bodies these routes send: an error envelope, or what `/who` echoes back.
interface Body {
  error?: { code?: string };
  auth?: Record<string, unknown>;
  key?: { narrowed?: boolean } & Record<string, unknown>;
}

let server: Server | null = null;
async function call(path: string, token = TOKEN, method = "GET"): Promise<{ status: number; code?: string; body: Body }> {
  const app = express();
  app.set("trust proxy", true);
  app.get("/fuel", requireAuth, requireSection("fuel", "view"), (_q, r) => r.json({ ok: true }));
  app.post("/fuel", requireAuth, requireSection("fuel", "manage"), (_q, r) => r.json({ ok: true }));
  app.get("/billing", requireAuth, requireSection("billing", "view"), (_q, r) => r.json({ ok: true }));
  app.get("/admin-only", requireAuth, requireRole("admin"), (_q, r) => r.json({ ok: true }));
  app.post("/card-lock", requireAuth, requireFreshAuth(), (_q, r) => r.json({ ok: true }));
  app.get("/me/devices", requireAuthOverLimit, (_q, r) => r.json({ ok: true }));
  app.get("/who", requireAuth, (q, r) => r.json({ auth: q.auth, key: q.apiKey }));
  app.post("/audited", requireAuth, async (q, r) => {
    await writeAudit(rec.client, { orgId: q.auth!.orgId!, actorId: q.auth!.userId, action: "test.act", meta: { request_id: "r1" } });
    r.json({ ok: true });
  });
  app.get("/twice", requireAuth, requireAuth, (_q, r) => r.json({ ok: true }));
  server = app.listen(0);
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}` },
  });
  const body = (await res.json()) as Body;
  await closeTestServer(server);
  server = null;
  return { status: res.status, code: body.error?.code, body };
}

beforeEach(async () => {
  resetApiKeyCache();
  resetApiKeyUsage();
  await resetApiTokenLimit(KEY);
});
afterEach(async () => {
  if (server) await closeTestServer(server);
});

describe("an API token is let in as its member", () => {
  it("a full-access token reads and writes where its role may, as that member and org", async () => {
    rec = world();
    expect((await call("/fuel")).status).toBe(200);
    expect((await call("/fuel", TOKEN, "POST")).status).toBe(200);
    const who = (await call("/who")).body;
    expect(who.auth).toMatchObject({ userId: USER, orgId: ORG, role: "admin", sessionId: null });
    expect(who.key).toMatchObject({ id: KEY, kind: "system", narrowed: false });
  });

  it("every read it makes to resolve the member is scoped to the token's own org", async () => {
    rec = world({ role: "dispatcher" });
    await call("/fuel");
    // api_keys is looked up by its hash: that read is what FINDS the org, so it cannot filter on it.
    expectOrgScoped(rec, ORG, { exempt: ["api_keys"] });
  });

  it("a section its role cannot see is refused, as it would be for a person in that role", async () => {
    rec = world({ role: "dispatcher" });
    expect((await call("/billing")).status).toBe(403);
  });

  it("the org's own overrides for the role still apply", async () => {
    rec = world({ role: "dispatcher", roleOverrides: [{ role: "dispatcher", section: "billing", access: "view" }] });
    expect((await call("/billing")).status).toBe(200);
  });
});

describe("its scopes narrow it (D-API17/D-API18)", () => {
  it("an admin token with Billing unticked is refused Billing and keeps Fuel", async () => {
    rec = world({ ceiling: { billing: "none" } });
    expect((await call("/billing")).status).toBe(403);
    expect((await call("/fuel")).status).toBe(200);
  });

  it("Write unticked leaves Read", async () => {
    rec = world({ ceiling: { fuel: "view" } });
    expect((await call("/fuel")).status).toBe(200);
    expect((await call("/fuel", TOKEN, "POST")).status).toBe(403);
  });

  it("a narrowed admin token is refused at a role gate, with its own code", async () => {
    rec = world({ ceiling: { billing: "none" } });
    expect(await call("/admin-only")).toMatchObject({ status: 403, code: "token_scope_too_narrow" });
  });

  it("a full-access admin token passes a role gate", async () => {
    rec = world();
    expect((await call("/admin-only")).status).toBe(200);
  });

  it("a 'cap' above the role is not narrowing and changes nothing", async () => {
    rec = world({ role: "dispatcher", ceiling: { billing: "manage" } });
    expect((await call("/billing")).status).toBe(403);
    expect((await call("/who")).body.key?.narrowed).toBe(false);
  });
});

describe("what refuses a token", () => {
  const cases: Array<[string, KeyState, number, string]> = [
    ["revoked", { revoked: true }, 401, "token_revoked"],
    ["expired", { expired: true }, 401, "token_expired"],
    ["its member removed", { member: false }, 401, "access_changed"],
    ["its member suspended", { suspended: true }, 401, "access_changed"],
    ["its member re-roled since approval", { role: "admin", acts_as_role: "dispatcher" }, 401, "access_changed"],
    ["a driver's", { role: "driver" }, 403, "token_not_allowed"],
    ["its org without API access", { apiAccess: false }, 403, "api_access_off"],
    ["a call from outside its address list", { ip: ["203.0.113.0/24"] }, 403, "ip_not_allowed"],
  ];
  for (const [name, state, status, code] of cases) {
    it(`${name} → ${status} ${code}`, async () => {
      rec = world(state);
      expect(await call("/fuel")).toMatchObject({ status, code });
    });
  }

  it("a call from inside its address list is let in", async () => {
    rec = world({ ip: ["127.0.0.0/8"] });
    expect((await call("/fuel")).status).toBe(200);
  });

  it("an unknown token → 401", async () => {
    rec = createSupabaseRecorder({ tables: { api_keys: [] } });
    expect(await call("/fuel")).toMatchObject({ status: 401, code: "unauthorized" });
  });

  it("the other environment's token is refused before any lookup", async () => {
    rec = world();
    expect((await call("/fuel", LIVE)).status).toBe(401);
    expect(rec.forTable("api_keys")).toHaveLength(0);
  });

  it("a token that cannot be checked is refused 503 — never let in on a guess", async () => {
    rec = createSupabaseRecorder({ tables: { api_keys: { data: null, error: { message: "down" } } } });
    expect(await call("/fuel")).toMatchObject({ status: 503, code: "unavailable" });
  });

  it("the routes for a person's own devices refuse every token (D-API2)", async () => {
    rec = world();
    expect(await call("/me/devices")).toMatchObject({ status: 403, code: "token_not_allowed" });
  });
});

describe("confirmed actions (D-API5)", () => {
  it("a step-up route refuses a token by default", async () => {
    rec = world();
    expect(await call("/card-lock", TOKEN, "POST")).toMatchObject({ status: 403, code: "step_up_required" });
  });

  it("and admits one an administrator allowed", async () => {
    rec = world({ mayStepUp: true });
    expect((await call("/card-lock", TOKEN, "POST")).status).toBe(200);
  });
});

describe("limits, counts, audit and cache (D-API7, D-API20)", () => {
  it("a token over its requests-per-minute gets 429", async () => {
    rec = world({ limit: 2, ceiling: {} });
    const app = express();
    app.get("/fuel", requireAuth, (_q, r) => r.json({ ok: true }));
    const s = app.listen(0);
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/fuel`;
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++) statuses.push((await fetch(url, { headers: { authorization: `Bearer ${TOKEN}` } })).status);
    await closeTestServer(s);
    expect(statuses).toEqual([200, 200, 429]);
  });

  it("a prefix mount and its router checking the token twice count and limit it once", async () => {
    rec = world();
    await call("/twice");
    expect(rec.forTable("api_keys")).toHaveLength(1);
  });

  it("every audit row written under a token names it, and a caller's own meta is kept", async () => {
    rec = world();
    await call("/audited", TOKEN, "POST");
    expect(rec.writtenRows("audit_logs")[0]!.meta).toEqual({ request_id: "r1", api_key_id: KEY });
  });

  it("an audit row written by a person carries no token", async () => {
    rec = world();
    await writeAudit(rec.client, { orgId: ORG, actorId: USER, action: "test.act" });
    expect(rec.writtenRows("audit_logs")[0]!.meta).toEqual({});
  });

  it("calls and refusals are counted per token per day and written through the increment function", async () => {
    rec = world({ ceiling: { billing: "none" } });
    await call("/fuel");
    await call("/billing");
    await flushApiKeyUsage(rec.client);
    const add = rec.rpcs().filter((c) => c.fn === "api_key_usage_add");
    expect(add).toHaveLength(1);
    expect(add[0]!.args).toMatchObject({ p_key: KEY, p_calls: 2, p_ok: 1, p_forbidden: 1, p_unauthorized: 0, p_rate_limited: 0 });
    const touched = rec.forTable("api_keys").filter((q) => q.write?.method === "update");
    expect(touched).toHaveLength(1);
    expect(touched[0]!.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }]));
  });

  it("a resolved token is cached; forgetting it makes the next call read again", async () => {
    rec = world();
    await call("/fuel");
    await call("/fuel");
    expect(rec.forTable("api_keys").filter((q) => q.write === null)).toHaveLength(1);
    forgetApiKey(KEY);
    await call("/fuel");
    expect(rec.forTable("api_keys").filter((q) => q.write === null)).toHaveLength(2);
  });
});

describe("a partner's token and a scheduled stop (D-API22, D-API20; 0683)", () => {
  const SYSTEM_USER = "00000000-0000-4000-8000-0000000000d1";

  it("a system token is let in as its own principal, with no membership, in its approved role", async () => {
    rec = world({ role: "dispatcher", systemUser: SYSTEM_USER });
    const who = (await call("/who")).body;
    expect(who.auth).toMatchObject({ userId: SYSTEM_USER, orgId: ORG, role: "dispatcher" });
    expect((await call("/billing")).status).toBe(403);
  });

  it("a system token that has lost its principal resolves to nobody", async () => {
    rec = world({ systemUser: null, member: false });
    expect(await call("/fuel")).toMatchObject({ status: 401, code: "access_changed" });
  });

  it("a token in its Replace grace still works until the moment it was set to stop", async () => {
    rec = world({ revokedAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect((await call("/fuel")).status).toBe(200);
  });

  it("and stops once that moment has passed", async () => {
    rec = world({ revokedAt: new Date(Date.now() - 1_000).toISOString() });
    expect(await call("/fuel")).toMatchObject({ status: 401, code: "token_revoked" });
  });
});
