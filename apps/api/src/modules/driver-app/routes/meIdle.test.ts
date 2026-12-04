import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { driverIdleResponseSchema, type AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `GET /api/me/idle` (DRIVER-APP-ENTERPRISE-PLAN DF-13, S8f): the driver's own row of the Idling page's Drivers tab for
 * the range asked — the board is mocked here (its numbers are `idleDriverBoard`'s own tests); what this pins is that
 * only the caller's row leaves, without its dollars, and that a range is bounded.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));
const board = vi.hoisted(() => ({ readIdleDriverBoard: vi.fn() }));
vi.mock("../../idle/index.js", async (real) => ({ ...(await real<object>()), readIdleDriverBoard: board.readIdleDriverBoard }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "11111111-2222-4333-8444-555555555555";

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

function seed(): void {
  rec = createSupabaseRecorder({ tables: { drivers: [{ id: DRIVER, user_id: "u-driver", org_id: ORG }] } });
  holder.client = rec.client;
}
const get = async (q: string) => {
  const res = await fetch(`${baseUrl}/api/me/idle?${q}`, { headers: { Authorization: "Bearer driver" } });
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


const row = (driverId: string) => ({ driverId, driverName: "x", engineOnH: 48, idleH: 6.2, avoidableH: 2.1, avoidableUsd: 19.4, idlePct: 12.9, score: 4.4 });

describe("GET /api/me/idle (DF-13)", () => {
  it("answers only the caller's own row of the board, without its dollars", async () => {
    seed();
    board.readIdleDriverBoard.mockResolvedValueOnce([row("someone-else"), row(DRIVER)]);
    const res = await get("from=2026-11-23&to=2026-11-29");
    expect(res.status).toBe(200);
    expect(driverIdleResponseSchema.parse(res.body)).toEqual({
      from: "2026-11-23",
      to: "2026-11-29",
      idle: { engineOnH: 48, idleH: 6.2, avoidableH: 2.1, idlePct: 12.9 },
    });
    expect(JSON.stringify(res.body)).not.toContain("Usd");
    expect(board.readIdleDriverBoard).toHaveBeenLastCalledWith(expect.anything(), ORG, "2026-11-23", "2026-11-29");
    expectOrgScoped(rec, ORG);
  });

  it("answers null when the week attributes no idle to the driver, and refuses an unbounded range", async () => {
    seed();
    board.readIdleDriverBoard.mockResolvedValueOnce([row("someone-else")]);
    expect((await get("from=2026-11-23&to=2026-11-29")).body).toMatchObject({ idle: null });
    expect((await get("from=2026-01-01&to=2026-12-01")).status).toBe(400);
    expect((await get("from=2026-11-29&to=2026-11-23")).status).toBe(400);
    expect((await get("from=yesterday&to=today")).status).toBe(400);
  });
});
