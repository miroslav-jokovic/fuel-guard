import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { driverHomeTimeResponseSchema, type AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `GET /api/me/home-time` (DRIVER-APP-ENTERPRISE-PLAN DF-18, S8e, D-HT21): the driver's own home time, by the
 * office's one state rule, through the real `/api/me` mount — and only theirs.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "11111111-2222-4333-8444-555555555555";

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

function seed(periods: unknown[]): void {
  rec = createSupabaseRecorder({
    tables: { drivers: [{ id: DRIVER, user_id: "u-driver", org_id: ORG }], driver_time_off: periods },
  });
  holder.client = rec.client;
}
const get = async () => {
  const res = await fetch(`${baseUrl}/api/me/home-time`, { headers: { Authorization: "Bearer driver" } });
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


const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

describe("GET /api/me/home-time (DF-18)", () => {
  it("answers the live period by the shared state and the last that ended, read for this driver and org-scoped", async () => {
    const [from, back, lastFrom, lastEnd] = [day(2), day(6), day(-14), day(-10)];
    seed([
      { start_at: from, expected_return_at: back, end_at: null, canceled_at: null },
      { start_at: lastFrom, expected_return_at: lastEnd, end_at: lastEnd, canceled_at: null },
    ]);
    const res = await get();
    expect(res.status).toBe(200);
    expect(driverHomeTimeResponseSchema.parse(res.body)).toEqual({
      current: { state: "scheduled", startAt: from, expectedReturnAt: back },
      last: { startAt: lastFrom, endAt: lastEnd },
    });
    const filters = rec.forTable("driver_time_off")[0]!.filters();
    expect(filters).toContainEqual({ col: "driver_id", val: DRIVER });
    expect(filters).toContainEqual({ col: "provider", val: "silvicom" });
    expectOrgScoped(rec, ORG);
  });

  it("answers nothing for a driver with no home time", async () => {
    seed([]);
    expect((await get()).body).toEqual({ current: null, last: null });
  });
});
