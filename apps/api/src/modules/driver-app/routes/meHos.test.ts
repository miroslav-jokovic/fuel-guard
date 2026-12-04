import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { driverHosResponseSchema, type AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `GET /api/me/hos` (DRIVER-APP-ENTERPRISE-PLAN DF-12, S8b, D-DA8): the driver's own Samsara clocks as the poll
 * stored them, with their age, through the real `/api/me` mount — and only theirs.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "11111111-2222-4333-8444-555555555555";

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

function seed(driver: Record<string, unknown>, clocks: unknown[]): void {
  rec = createSupabaseRecorder({
    tables: { drivers: [{ id: DRIVER, user_id: "u-driver", org_id: ORG, ...driver }], driver_hos_clocks: clocks },
  });
  holder.client = rec.client;
}
const get = async () => {
  const res = await fetch(`${baseUrl}/api/me/hos`, { headers: { Authorization: "Bearer driver" } });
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

describe("GET /api/me/hos (DF-12)", () => {
  it("answers the driver's own clocks with their age, read by their Samsara id and org-scoped", async () => {
    const fetchedAt = new Date(Date.now() - 2 * 60_000).toISOString();
    seed({ samsara_driver_id: "s-1" }, [
      { samsara_driver_id: "s-1", duty_status: "driving", drive_remaining_ms: 18_000_000, shift_remaining_ms: "25200000", cycle_remaining_ms: 180_000_000, break_remaining_ms: null, fetched_at: fetchedAt },
    ]);
    const res = await get();
    expect(res.status).toBe(200);
    expect(driverHosResponseSchema.parse(res.body)).toEqual({
      state: "current",
      hos: { status: "driving", driveRemainingMs: 18_000_000, shiftRemainingMs: 25_200_000, cycleRemainingMs: 180_000_000, breakRemainingMs: null, fetchedAt },
    });
    expect(rec.forTable("driver_hos_clocks")[0]!.filters()).toContainEqual({ col: "samsara_driver_id", val: "s-1" });
    expectOrgScoped(rec, ORG);
  });

  it("says stale, not linked, or no clocks — never an empty claim", async () => {
    seed({ samsara_driver_id: "s-1" }, [
      { samsara_driver_id: "s-1", duty_status: "off_duty", drive_remaining_ms: 1, shift_remaining_ms: 1, cycle_remaining_ms: 1, break_remaining_ms: 1, fetched_at: new Date(Date.now() - 3_600_000).toISOString() },
    ]);
    expect((await get()).body.state).toBe("stale");
    seed({ samsara_driver_id: null }, []);
    expect((await get()).body).toEqual({ state: "not_linked", hos: null });
    seed({ samsara_driver_id: "s-1" }, []);
    expect((await get()).body).toEqual({ state: "no_clock", hos: null });
  });
});
