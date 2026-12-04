import { createHash } from "node:crypto";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DRIVER_CONSENT_FORM_VERSION, type AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";

/**
 * The signed consent form (ORC-CN1, D-ORC80), through the real mounts: the office makes a link (replacing the driver's
 * open one, keeping only the token's hash), the driver opens it and signs, and the signature goes to the database as
 * one call carrying only the ticked boxes, the words shown, the signer's address and browser. Refusals each say what
 * to do; the public side never reads outside the link's carrier.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DANA = "90000000-0000-4000-8000-0000000000a0";
const REX = "90000000-0000-4000-8000-0000000000a3";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const LINK = "33333333-3333-4333-8333-333333333333";
const TOKEN = "Abcdefghijklmnopqrstuv_-";
const hash = (t: string) => createHash("sha256").update(t).digest("hex");
const ctx = (userId: string, role: string): AuthContext => ({ userId, email: `${role}@x.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = { dispatcher: ctx(DANA, "dispatcher"), recruiter: ctx(REX, "recruiter") };
const OFFICE_EXEMPT = ["audit_logs", "organizations", "org_role_surface_access", "user_surface_access", "org_section_access", "user_section_access"];

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

const call = (path: string, init: RequestInit & { token?: string } = {}) =>
  fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", "user-agent": "DriverPhone/1.0", ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}) },
  });
const sign = (body: unknown, token = TOKEN) => call(`/api/public/driver-consent/${token}/sign`, { method: "POST", body: JSON.stringify(body) });

function seed(o: { phone?: string | null; link?: Record<string, unknown> | null; consents?: Record<string, unknown>[]; rpcError?: string } = {}): void {
  const link = o.link === null ? [] : [{
    id: LINK, org_id: ORG, driver_id: DRIVER, phone: "+17085550100", token_hash: hash(TOKEN),
    expires_at: "2099-01-01T00:00:00Z", opened_at: null, signed_at: null, revoked_at: null, ...o.link,
  }];
  const links = postgrestFixture(link);
  const consents = postgrestFixture(o.consents ?? []);
  rec = createSupabaseRecorder({
    tables: {
      org_role_surface_access: [], user_surface_access: [], org_section_access: [], user_section_access: [],
      drivers: postgrestFixture([{ org_id: ORG, id: DRIVER, full_name: "Dana Q Driver", phone: o.phone === undefined ? "(708) 555-0100" : o.phone }]),
      driver_consent_links: (q: RecordedQuery) => (q.write?.method === "insert" ? [{ id: "new-link" }] : q.write ? [] : links(q)),
      driver_contact_consents: (q: RecordedQuery) => (q.write ? [] : consents(q)),
      organizations: [{ name: "Silvicom Inc", dot_number: "1", address_line1: "a", city: "c", state: "IL", postal_code: "6" }],
      audit_logs: [],
    },
    rpc: { sign_driver_consent_link: o.rpcError ? { error: { code: o.rpcError, message: "refused" } } : { org_id: ORG } },
  });
  holder.client = rec.client;
}
const writes = (table: string, method: string) =>
  rec.forTable(table).filter((q) => q.write?.method === method);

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

describe("the office makes a link", () => {
  it("replaces the driver's open link, keeps only the token's hash, and hands the token back once", async () => {
    seed();
    const res = await call(`/api/driver-consent/${DRIVER}/link`, { method: "POST", token: "dispatcher" });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const view = (await res.json()) as { url: string; expiresAt: string };
    const token = /\/consent\/([A-Za-z0-9_-]{24})$/.exec(view.url)?.[1];
    expect(token).toBeDefined();

    const revoke = writes("driver_consent_links", "update")[0]!;
    expect(revoke.write!.payload).toHaveProperty("revoked_at");
    expect(revoke.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "driver_id", val: DRIVER }]));
    const made = writes("driver_consent_links", "insert")[0]!.write!.payload as Record<string, unknown>;
    expect(made).toMatchObject({ org_id: ORG, driver_id: DRIVER, phone: "+17085550100", created_by: DANA, token_hash: hash(token!) });
    expect(JSON.stringify(made)).not.toContain(token!);
    expect(writes("audit_logs", "insert").map((q) => (q.write!.payload as { action: string }).action)).toEqual(["driver_consent.link_made"]);
    expectOrgScoped(rec, ORG, { exempt: OFFICE_EXEMPT });
  });

  it("refuses a driver with no mobile number, and anybody who does not manage Dispatch", async () => {
    seed({ phone: null });
    expect((await call(`/api/driver-consent/${DRIVER}/link`, { method: "POST", token: "dispatcher" })).status).toBe(422);
    seed();
    expect((await call(`/api/driver-consent/${DRIVER}/link`, { method: "POST", token: "recruiter" })).status).toBe(403);
    expect(writes("driver_consent_links", "insert")).toEqual([]);
  });
});

describe("the driver opens the form", () => {
  it("shows the carrier, their first name, the number's last four, and the words of each box; stamps the first opening", async () => {
    seed();
    const res = await call(`/api/public/driver-consent/${TOKEN}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const v = (await res.json()) as { words: { texts: string; calls: string; terms: string } };
    expect(v).toMatchObject({ carrier: "Silvicom Inc", firstName: "Dana", phoneLast4: "0100", version: DRIVER_CONSENT_FORM_VERSION, signedAt: null, agreed: null });
    expect(v.words.texts).toContain("ending 0100");
    expect(v.words.texts).toContain("Reply STOP to end");
    expect(v.words.calls).toContain("automated assistant");
    expect(v.words.terms).toContain("not a condition of my job");
    expect(writes("driver_consent_links", "update")[0]!.write!.payload).toHaveProperty("opened_at");
    expectOrgScoped(rec, ORG, { exempt: [...OFFICE_EXEMPT, "driver_consent_links"] });
  });

  it("says what to do with a link that is malformed, unknown, replaced or expired", async () => {
    seed();
    expect((await call(`/api/public/driver-consent/short`)).status).toBe(404);
    expect(rec.forTable("driver_consent_links")).toEqual([]);
    seed({ link: null });
    expect((await call(`/api/public/driver-consent/${TOKEN}`)).status).toBe(404);
    seed({ link: { revoked_at: "2026-12-04T00:00:00Z" } });
    expect(await (await call(`/api/public/driver-consent/${TOKEN}`)).json()).toMatchObject({ error: { code: "link_replaced" } });
    seed({ link: { expires_at: "2026-01-01T00:00:00Z" } });
    expect((await call(`/api/public/driver-consent/${TOKEN}`)).status).toBe(410);
  });

  it("a signed link shows what was agreed, read from the grants", async () => {
    seed({
      link: { signed_at: "2026-12-04T18:00:00Z" },
      consents: [{ org_id: ORG, source_ref: `driver_consent_link:${LINK}`, channel: "calls" }],
    });
    const v = await (await call(`/api/public/driver-consent/${TOKEN}`)).json();
    expect(v).toMatchObject({ signedAt: "2026-12-04T18:00:00Z", agreed: { texts: false, calls: true } });
    expect(writes("driver_consent_links", "update")).toEqual([]);
  });
});

describe("the driver signs", () => {
  it("sends only the ticked boxes, with the words shown, their name, address and browser, as one database call", async () => {
    seed();
    const res = await sign({ texts: false, calls: true, signedName: "  Dana Q Driver " });
    expect(res.status).toBe(200);
    const [rpc] = rec.rpcs();
    expect(rpc!.fn).toBe("sign_driver_consent_link");
    const args = rpc!.args as Record<string, unknown> & { p_grants: Array<{ channel: string; words: string }> };
    expect(args).toMatchObject({ p_token_hash: hash(TOKEN), p_signed_name: "Dana Q Driver", p_user_agent: "DriverPhone/1.0", p_version: DRIVER_CONSENT_FORM_VERSION });
    expect(String(args.p_ip)).toMatch(/127\.0\.0\.1|::1/);
    expect(args.p_grants.map((g) => g.channel)).toEqual(["calls"]);
    expect(args.p_grants[0]!.words).toContain("automated assistant");
    expect(args.p_grants[0]!.words).toContain("not a condition of my job");
    const audit = writes("audit_logs", "insert").map((q) => q.write!.payload as Record<string, unknown>);
    expect(audit).toEqual([expect.objectContaining({ action: "driver_consent.form_signed", actor_id: null })]);
  });

  it("refuses yes to nothing before reaching the database, and turns the database's refusals into answers", async () => {
    seed();
    expect((await sign({ texts: false, calls: false, signedName: "Dana" })).status).toBe(400);
    expect((await sign({ texts: true, calls: false, signedName: "" })).status).toBe(400);
    expect(rec.rpcs()).toEqual([]);
    seed({ rpcError: "DL022" });
    expect(await (await sign({ texts: true, calls: false, signedName: "Dana" })).json()).toMatchObject({ error: { code: "already_signed" } });
    seed({ rpcError: "DL023" });
    expect((await sign({ texts: true, calls: false, signedName: "Dana" })).status).toBe(410);
    expect(writes("audit_logs", "insert")).toEqual([]);
  });
});
