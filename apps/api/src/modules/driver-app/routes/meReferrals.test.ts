import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `POST /api/me/referrals` (DRIVER-APP-ENTERPRISE-PLAN DF-19, S8h) through the real `/api/me` mount. Recruiting's
 * accept is mocked (the sink's own tests and the leads matrix own the store and the bell); what this pins is who the
 * referral is from, that a replay is not a second audit, and that the audit carries nobody's name or number.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));
const recruiting = vi.hoisted(() => ({ acceptDriverReferral: vi.fn() }));
vi.mock("../../recruiting/index.js", async (real) => ({ ...(await real<object>()), acceptDriverReferral: recruiting.acceptDriverReferral }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "11111111-2222-4333-8444-555555555555";

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

function seed(): void {
  rec = createSupabaseRecorder({ tables: { drivers: [{ id: DRIVER, user_id: "u-driver", org_id: ORG }], audit_logs: [] } });
  holder.client = rec.client;
}
const post = async (body: unknown) => {
  const res = await fetch(`${baseUrl}/api/me/referrals`, {
    method: "POST",
    headers: { Authorization: "Bearer driver", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (t: string): Promise<AuthContext> => {
    if (t !== "driver") throw new Error("bad token");
    return { userId: "u-driver", email: "d@x.test", orgId: ORG, role: "driver" } as AuthContext;
  };
  await new Promise<void>((done) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
});
afterAll(async () => closeTestServer(server));

const ACTION = "7b0b6f0e-3c8a-4a51-9f1e-2c2f3b0b9a11";
const REFERRAL = { action_id: ACTION, full_name: "Dana Kelly", phone: "(312) 555-0142", note: "drove flatbed with me" };

describe("POST /api/me/referrals (DF-19)", () => {
  it("hands the referral to recruiting as from the calling driver, and audits the lead without the person's details", async () => {
    seed();
    recruiting.acceptDriverReferral.mockResolvedValueOnce({ stored: "new", leadId: "lead-1" });
    const res = await post(REFERRAL);
    expect([res.status, res.body]).toEqual([201, { status: "recorded" }]);
    const [, , , org, driver, input] = recruiting.acceptDriverReferral.mock.calls.at(-1)!;
    expect([org, driver, input.action_id]).toEqual([ORG, DRIVER, ACTION]);
    const audit = JSON.stringify(rec.writtenRows("audit_logs"));
    expect(audit).toContain("recruitment.lead_referred");
    expect(audit).not.toMatch(/Dana|555|flatbed/);
    expectOrgScoped(rec, ORG);
  });

  it("a replayed send is the same lead: 200, and no second audit", async () => {
    seed();
    recruiting.acceptDriverReferral.mockResolvedValueOnce({ stored: "duplicate", leadId: "lead-1" });
    const res = await post(REFERRAL);
    expect([res.status, res.body]).toEqual([200, { status: "replayed" }]);
    expect(rec.writtenRows("audit_logs")).toHaveLength(0);
  });

  it("refuses a number nobody can call, before recruiting is asked", async () => {
    seed();
    recruiting.acceptDriverReferral.mockClear();
    expect((await post({ ...REFERRAL, phone: "555" })).status).toBe(400);
    expect(recruiting.acceptDriverReferral).not.toHaveBeenCalled();
  });
});
