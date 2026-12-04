import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response as ExpressResponse } from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { v1ErrorSchema, v1LoadDispatchSchema, type AuthContext, type LoadDispatch } from "@silvicom/shared";
import { createSupabaseRecorder, type SupabaseRecorder } from "../testing/supabaseRecorder.js";
import { closeTestServer } from "../testing/httpServer.js";

/**
 * `/v1` writes (INTEGRATION-API-PLAN API-5w), first wave: `POST /v1/loads/{id}/dispatch`.
 *
 * `v1.test.ts` keeps the door database-free; a write cannot be, because its module gate and its
 * Idempotency-Key store both ask the database. So here the database is a recorder and Send itself
 * (`sendLoadToDriver`, pinned in `dispatchToDriver.test.ts`) is replaced: what these pin is the ORDER of
 * the gates, the `/v1` spelling of the answer, and that a refusal keeps the module's own code. The
 * section gate is the real one, so "Dispatch at Read cannot send" is proved against the real matrix.
 */

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ORG_WITHOUT_DISPATCH = "0a1b2c3d-4e5f-4a6b-8c7d-000000000002";
const LOAD = "33333333-3333-4333-8333-333333333333";
const DRIVER = "44444444-4444-4444-8444-444444444444";

let rec: SupabaseRecorder;
let moduleOn = true;
let sendResult: { ok: true; data: LoadDispatch } | { ok: false; status: number; code: string; message: string };
const sendCalls: unknown[][] = [];

vi.mock("../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));
vi.mock("../middleware/auth.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../middleware/auth.js")>();
  const who: Record<string, AuthContext> = {
    admin: { userId: "u-admin", email: "a@example.test", orgId: ORG, role: "admin" },
    auditor: { userId: "u-aud", email: "au@example.test", orgId: ORG, role: "auditor" },
    elsewhere: { userId: "u-x", email: "x@example.test", orgId: ORG_WITHOUT_DISPATCH, role: "admin" },
  };
  return {
    ...real,
    requireAuth: (req: Request, _res: ExpressResponse, next: NextFunction) => {
      req.auth = who[(req.get("authorization") ?? "").replace("Bearer ", "")]!;
      next();
    },
    requireOrg: (_req: Request, _res: ExpressResponse, next: NextFunction) => next(),
  };
});
vi.mock("../modules/loads/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/loads/index.js")>()),
  sendLoadToDriver: async (...args: unknown[]) => {
    sendCalls.push(args);
    return sendResult;
  },
}));

const { v1Router } = await import("./v1.js");

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => ((req as unknown as { rawBody?: Buffer }).rawBody = buf) }));
  app.use("/v1", v1Router());
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});
afterAll(async () => {
  await closeTestServer(server);
});

beforeEach(() => {
  moduleOn = true;
  sendCalls.length = 0;
  sendResult = {
    ok: true,
    data: {
      id: "55555555-5555-4555-8555-555555555555",
      loadId: LOAD,
      driverId: DRIVER,
      driverName: "Pat Driver",
      sentBy: "u-admin",
      sentAt: "2026-12-04T18:00:00.000000+00:00",
      channel: "app",
      outcome: "sent",
      outcomeReason: null,
      body: "Carrier: load 1001",
    },
  };
  rec = createSupabaseRecorder({
    rpc: (fn: string, args: unknown) => {
      if (fn === "org_module_enabled") return (args as { p_org?: string }).p_org === ORG_WITHOUT_DISPATCH ? false : moduleOn;
      if (fn === "api_idempotency_claim") return [{ outcome: "claimed", response_status: null, response_body: null }];
      return null;
    },
  });
});

const send = (token: string, body: unknown, key: string | null = "key-1", load = LOAD) =>
  fetch(`${base}/v1/loads/${load}/dispatch`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
    body: JSON.stringify(body),
  });

const rpcNames = () => rec.rpcs().map((r) => r.fn);

async function expectError(res: Response, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(v1ErrorSchema.shape.error.pick({ code: true }).parse(((await res.json()) as { error: unknown }).error).code).toBe(code);
}

describe("POST /v1/loads/{id}/dispatch", () => {
  it("sends through the board's own Send and answers 201 in the /v1 spelling", async () => {
    const res = await send("admin", { driver_id: DRIVER });
    expect(res.status).toBe(201);
    const body = v1LoadDispatchSchema.strict().parse(await res.json());
    expect(body).toMatchObject({ load_id: LOAD, driver_id: DRIVER, channel: "app", outcome: "sent", outcome_reason: null });
    expect(sendCalls).toEqual([[rec.client, {}, ORG, "u-admin", LOAD, DRIVER]]);
  });

  it("a token with Dispatch at Read only is refused BEFORE the idempotency store is touched", async () => {
    await expectError(await send("auditor", { driver_id: DRIVER }), 403, "forbidden");
    expect(rpcNames()).not.toContain("api_idempotency_claim");
    expect(sendCalls).toHaveLength(0);
  });

  it("a carrier without the Dispatch module is refused, whatever the token", async () => {
    await expectError(await send("elsewhere", { driver_id: DRIVER }), 403, "module_disabled");
    expect(sendCalls).toHaveLength(0);
  });

  it("needs an Idempotency-Key", async () => {
    await expectError(await send("admin", { driver_id: DRIVER }, null), 400, "idempotency_key_required");
    expect(sendCalls).toHaveLength(0);
  });

  it("refuses a body without a driver id, and a load id that is not an id", async () => {
    await expectError(await send("admin", { driverId: DRIVER }), 400, "invalid_request");
    await expectError(await send("admin", { driver_id: DRIVER }, "key-2", "not-a-load"), 404, "not_found");
    expect(sendCalls).toHaveLength(0);
  });

  it("a refusal from Send keeps its own status and code", async () => {
    sendResult = { ok: false, status: 409, code: "load_closed", message: "This load is already delivered or canceled" };
    await expectError(await send("admin", { driver_id: DRIVER }), 409, "load_closed");
  });
});
