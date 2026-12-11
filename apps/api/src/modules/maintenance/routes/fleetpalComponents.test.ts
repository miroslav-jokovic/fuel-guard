import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext, FleetpalComponentSearchResponse } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `GET /api/maintenance/fleetpal/components?q=` through the real mount (BOARD YELLOW orders-v 2): who may search,
 * what a short query, a carrier without FleetPal and a FleetPal outage each answer. The FleetPal side is
 * `readComponentSearch`, stubbed here; `searchComponents` itself is proven in `fleetpal/vmrs.test.ts`.
 */

const holder = vi.hoisted(() => ({ client: null as unknown, search: vi.fn() }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));
vi.mock("../../fleetpal/componentCodes.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../fleetpal/componentCodes.js")>()),
  readComponentSearch: holder.search,
}));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ctx = (userId: string, role: string): AuthContext => ({ userId, email: `${role}@example.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = {
  auditor: ctx("90000000-0000-4000-8000-0000000000a2", "auditor"),
  driver: ctx("90000000-0000-4000-8000-0000000000a4", "driver"),
};

let server: Server;
let baseUrl: string;
const search = (q: string | null, token = "auditor") =>
  fetch(`${baseUrl}/api/maintenance/fleetpal/components${q === null ? "" : `?q=${encodeURIComponent(q)}`}`, { headers: { Authorization: `Bearer ${token}` } });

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
beforeEach(() => {
  holder.client = createSupabaseRecorder({ tables: { org_role_surface_access: [], user_surface_access: [], org_role_permissions: [] } }).client;
  holder.search.mockReset();
});

describe("the component picker's search", () => {
  it("answers a Maintenance viewer FleetPal's choices for this carrier, and refuses a driver before FleetPal is asked", async () => {
    holder.search.mockResolvedValue([{ id: "SVQX9Nc4", code: "013-001-001", description: "BRAKE SHOE", level: 3 }]);
    const res = await search("brake shoe");
    expect(res.status).toBe(200);
    expect((await res.json()) as FleetpalComponentSearchResponse).toEqual({
      connected: true,
      components: [{ id: "SVQX9Nc4", code: "013-001-001", description: "BRAKE SHOE", level: 3 }],
    });
    expect(holder.search).toHaveBeenCalledWith(expect.anything(), expect.anything(), ORG, "brake shoe");

    holder.search.mockClear();
    expect((await search("brake", "driver")).status).toBe(403);
    expect(holder.search).not.toHaveBeenCalled();
  });

  it("refuses fewer than two letters, or no query, with words and without asking FleetPal", async () => {
    for (const q of [null, "", " b "]) {
      const res = await search(q);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: { message: string } }).error.message).toMatch(/two letters/);
    }
    expect(holder.search).not.toHaveBeenCalled();
  });

  it("says a carrier without FleetPal has nothing to search — not an error, not an empty match", async () => {
    holder.search.mockResolvedValue(null);
    expect(await (await search("brake")).json()).toEqual({ connected: false, components: [] });
  });

  it("⚠ a FleetPal outage is a 502 in words, never an empty list that reads as 'nothing matches'", async () => {
    holder.search.mockRejectedValue(new Error("FleetPal 503"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await search("brake");
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("fleetpal_unavailable");
    warn.mockRestore();
  });
});
