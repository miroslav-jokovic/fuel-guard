import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { V1_ACTIONS, V1_RESOURCES, v1ActionRoute, v1ErrorSchema, type AuthContext } from "@silvicom/shared";
import { createApp } from "../app.js";
import { loadEnv } from "../env.js";
import { closeTestServer } from "../testing/httpServer.js";
import { everyRoute } from "../testing/routeWalk.js";

/**
 * `/v1` at the door (INTEGRATION-API-PLAN API-4a): authentication, the section gate, query validation
 * and the error envelope — everything decided before a query runs. No Supabase is mocked here (the
 * house rule, see `modules/roster/routes/archive.test.ts`); the read itself is pinned in
 * `modules/roster/v1Drivers.test.ts` and the paging in `lib/v1Paging.test.ts`.
 */

let server: Server;
let baseUrl: string;
let errorLog: ReturnType<typeof vi.spyOn>;

const CTX: Record<string, AuthContext> = {
  admin: { userId: "u-admin", email: "a@silvicominc.com", orgId: "org-1", role: "admin" },
  driver: { userId: "u-drv", email: "d@silvicominc.com", orgId: "org-1", role: "driver" },
  pending: { userId: "u-new", email: "n@silvicominc.com", orgId: null, role: null },
};

beforeAll(async () => {
  // A request that passes every gate reaches getSupabaseAdmin(), which throws in a test env with no
  // database: that 500 is the proof the gates let it through. Its stack is expected noise.
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (t: string): Promise<AuthContext> => {
    const ctx = CTX[t];
    if (!ctx) throw new Error("bad token");
    return ctx;
  };
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  errorLog.mockRestore();
  await closeTestServer(server);
});

const get = (path: string, token?: string) =>
  fetch(`${baseUrl}/v1${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

const DRIVER = "44444444-4444-4444-8444-444444444444";

/** Every /v1 error is the v1 envelope, and its request id is the one in the header. */
async function expectV1Error(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  const body = v1ErrorSchema.parse(await res.json());
  expect(body.error.code).toBe(code);
  expect(body.error.request_id).toBe(res.headers.get("x-request-id"));
}

describe("/v1 — the door", () => {
  it("401 without a token, in the v1 error envelope with the request id", async () => {
    await expectV1Error(await get("/drivers"), 401, "unauthorized");
  });

  it("403 for a signed-in account with no organisation", async () => {
    await expectV1Error(await get("/drivers", "pending"), 403, "no_membership");
  });

  it("403 for a caller whose role cannot view the resource's section", async () => {
    await expectV1Error(await get("/drivers", "driver"), 403, "forbidden");
  });

  it("400 for a bad limit, a zoneless updated_since, or a cursor this API did not write — before any read", async () => {
    await expectV1Error(await get("/drivers?limit=0", "admin"), 400, "invalid_request");
    await expectV1Error(await get("/drivers?limit=501", "admin"), 400, "invalid_request");
    await expectV1Error(await get("/drivers?updated_since=2026-12-01T00:00:00", "admin"), 400, "invalid_request");
    await expectV1Error(await get("/drivers?cursor=made-up", "admin"), 400, "invalid_request");
  });

  it("a caller who passes every gate reaches the read (500 here only because tests have no database), still enveloped", async () => {
    await expectV1Error(await get("/drivers?updated_since=2026-12-01T00:00:00Z&limit=10", "admin"), 500, "internal_error");
  });

  it("an unknown /v1 path is a JSON 404, never the web app's page", async () => {
    await expectV1Error(await get("/nothing-here", "admin"), 404, "not_found");
  });

  it("answers with Cache-Control: no-store — carrier data must not sit in a shared cache", async () => {
    expect((await get("/drivers", "driver")).headers.get("cache-control")).toBe("no-store");
  });
});

describe("/v1 — one row by id (API-5w)", () => {
  it("is gated like its list: 401 without a token, 403 for a role without the section", async () => {
    await expectV1Error(await get(`/drivers/${DRIVER}`), 401, "unauthorized");
    await expectV1Error(await get(`/drivers/${DRIVER}`, "driver"), 403, "forbidden");
  });

  it("a malformed id is a 404 before any read (no Postgres cast error reaches the caller)", async () => {
    await expectV1Error(await get("/drivers/not-a-uuid", "admin"), 404, "not_found");
  });

  it("a well-formed id passes the gates and reaches the read (500 here only because tests have no database)", async () => {
    await expectV1Error(await get(`/trucks/${DRIVER}`, "admin"), 500, "internal_error");
  });
});

describe("/v1 — one catalogue", () => {
  it("serves exactly what V1_RESOURCES and V1_ACTIONS publish, each behind its section's gate", () => {
    const routes = [...everyRoute()].filter(([k]) => / \/v1\//.test(k));
    const expected = [
      ...V1_RESOURCES.flatMap((r) => [`GET /v1${r.path}`, `GET /v1${r.path}/:id`]),
      ...V1_ACTIONS.map((a) => `POST /v1${v1ActionRoute(a)}`),
    ];
    expect(routes.map(([k]) => k).sort()).toEqual(expected.sort());
    const byKey = new Map(routes);
    for (const r of V1_RESOURCES) {
      for (const key of [`GET /v1${r.path}`, `GET /v1${r.path}/:id`]) {
        const gates = byKey.get(key) ?? [];
        expect(gates).toContain(`role(${r.section}/view)`);
        if ("module" in r) expect(gates.some((g) => g.startsWith("module"))).toBe(true);
      }
    }
    for (const a of V1_ACTIONS) {
      const gates = byKey.get(`POST /v1${v1ActionRoute(a)}`) ?? [];
      expect(gates).toContain(`role(${a.section}/manage)`);
      if ("module" in a) expect(gates.some((g) => g.startsWith("module"))).toBe(true);
    }
  });
});
