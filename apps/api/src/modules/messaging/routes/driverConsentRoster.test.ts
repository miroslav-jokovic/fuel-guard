import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { driverConsentFormEmailKey, type AuthContext, type DriverConsentRosterResponse } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";

/**
 * The Drivers list's consent read (ORC-CN4), through the real mounts: every driver's progress from the grants and the
 * newest form link, open to Dispatch AND Safety (a safety manager holds `dispatch: none`), refused to a recruiter, and
 * every read scoped to the session's carrier.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ctx = (userId: string, role: string): AuthContext => ({ userId, email: `${role}@x.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = {
  dispatcher: ctx("90000000-0000-4000-8000-0000000000a0", "dispatcher"),
  safety: ctx("90000000-0000-4000-8000-0000000000a1", "safety_manager"),
  recruiter: ctx("90000000-0000-4000-8000-0000000000a3", "recruiter"),
};
const OFFICE_EXEMPT = ["organizations", "org_role_surface_access", "user_surface_access", "org_section_access", "user_section_access"];
const FUTURE = "2099-01-01T00:00:00Z";
const PHONE = "+17085550101";

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

const grant = (driver_id: string, channel: string, state: string, method: string, recorded_at: string) =>
  ({ org_id: ORG, driver_id, phone: PHONE, channel, state, method, recorded_at });
const link = (id: string, driver_id: string, extra: Record<string, unknown> = {}) =>
  ({ id, org_id: ORG, driver_id, created_at: "2026-12-01T00:00:00Z", expires_at: FUTURE, opened_at: null, signed_at: null, revoked_at: null, ...extra });

function seed(): void {
  rec = createSupabaseRecorder({
    tables: {
      org_role_surface_access: [], user_surface_access: [], org_section_access: [], user_section_access: [],
      drivers: postgrestFixture(["amy", "dee", "eve", "ola", "bob", "stu"].map((id) => ({ org_id: ORG, id }))),
      driver_contact_consents: postgrestFixture([
        grant("amy", "texts", "granted", "verbal", "2026-12-03T00:00:00Z"),
        grant("dee", "texts", "granted", "web_form", "2026-12-02T00:00:00Z"),
        grant("dee", "calls", "granted", "web_form", "2026-12-02T00:00:00Z"),
        grant("stu", "texts", "granted", "verbal", "2026-12-01T00:00:00Z"),
        grant("stu", "texts", "revoked", "sms_stop", "2026-12-04T00:00:00Z"),
      ]),
      driver_consent_links: postgrestFixture([
        link("dee-link", "dee", { signed_at: "2026-12-02T00:00:00Z" }),
        link("eve-link", "eve"),
        link("ola-link", "ola", { opened_at: "2026-12-03T00:00:00Z" }),
      ]),
      communications: postgrestFixture([
        { id: "c-eve", org_id: ORG, dedup_key: driverConsentFormEmailKey("eve-link"), counterpart_address: "eve@x.test", occurred_at: "2026-12-01T00:00:00Z" },
      ]),
      communication_events: postgrestFixture([]),
      organizations: [{ name: "Silvicom Inc" }],
    },
  });
  holder.client = rec.client;
}

const call = (token: string) => fetch(`${baseUrl}/api/driver-consent/roster`, { headers: { Authorization: `Bearer ${token}` } });

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test", WEB_APP_URL: "https://app.example.test" } as NodeJS.ProcessEnv));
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

describe("GET /api/driver-consent/roster (ORC-CN4)", () => {
  it("answers every driver: agreed by form or by phone, said no, opened, emailed, not sent — each read scoped to the carrier", async () => {
    seed();
    const res = await call("dispatcher");
    expect(res.status).toBe(200);
    const by = new Map(((await res.json()) as DriverConsentRosterResponse).drivers.map((r) => [r.driverId, r]));
    expect(by.get("amy")).toMatchObject({ progress: "agreed", agreedBy: "phone", texts: "granted", calls: "none" });
    expect(by.get("dee")).toMatchObject({ progress: "agreed", agreedBy: "form", texts: "granted", calls: "granted", signedAt: "2026-12-02T00:00:00Z" });
    expect(by.get("stu")).toMatchObject({ progress: "declined", agreedBy: null });
    expect(by.get("ola")).toMatchObject({ progress: "opened", openedAt: "2026-12-03T00:00:00Z" });
    expect(by.get("eve")).toMatchObject({ progress: "sent", sentAt: "2026-12-01T00:00:00Z" });
    expect(by.get("bob")).toMatchObject({ progress: "not_sent" });
    expectOrgScoped(rec, ORG, { exempt: OFFICE_EXEMPT });
  });

  it("a safety manager reads it too — Safety follows up beside Dispatch — and a recruiter is refused", async () => {
    seed();
    expect((await call("safety")).status).toBe(200);
    expect((await call("recruiter")).status).toBe(403);
  });
});
