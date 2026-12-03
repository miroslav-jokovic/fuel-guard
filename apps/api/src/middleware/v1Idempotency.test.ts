import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createSupabaseRecorder, type SupabaseRecorder } from "../testing/supabaseRecorder.js";
import { closeTestServer } from "../testing/httpServer.js";

/**
 * The `/v1` Idempotency-Key middleware (API-4i part 2). The store's own decisions — one claim, replay,
 * mismatch, in progress, takeover — are pinned against real SQL in `supabase/tests/api-idempotency.test.mjs`;
 * this file pins what the API does with each outcome, and what it stores.
 */

let rec: SupabaseRecorder;
let outcome: { outcome: string; response_status: number | null; response_body: unknown } | { error: { message: string } };
vi.mock("../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));

const { v1Idempotency, requestHash } = await import("./v1Idempotency.js");

let server: Server;
let base: string;
let handlerRuns = 0;
let handlerStatus = 201;
let errorLog: ReturnType<typeof vi.spyOn>;

beforeAll(async () => {
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => ((req as unknown as { rawBody?: Buffer }).rawBody = buf) }));
  app.use((req, _res, next) => {
    req.auth = { userId: "u-1", email: null, orgId: "org-1", role: "admin" };
    if (req.get("authorization") === "Bearer token") {
      req.apiKey = { id: "key-1", kind: "system", mayStepUp: false, rateLimitPerMinute: 300, narrowed: false };
    }
    next();
  });
  app.use(v1Idempotency);
  app.all("/v1/things", (_req, res) => {
    handlerRuns++;
    if (handlerStatus === 204) res.status(204).end();
    else res.status(handlerStatus).json({ data: { id: "t-1" } });
  });
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});
afterAll(async () => {
  errorLog.mockRestore();
  await closeTestServer(server);
});

beforeEach(() => {
  handlerRuns = 0;
  handlerStatus = 201;
  outcome = { outcome: "claimed", response_status: null, response_body: null };
  rec = createSupabaseRecorder({ rpc: (fn) => (fn === "api_idempotency_claim" ? ("error" in outcome ? outcome : [outcome]) : null) });
});

const send = (method: string, headers: Record<string, string> = {}, body: unknown = { name: "x" }) =>
  fetch(`${base}/v1/things`, {
    method,
    headers: { "content-type": "application/json", authorization: "Bearer token", ...headers },
    body: method === "GET" ? undefined : JSON.stringify(body),
  });

/** Settling runs after the answer leaves on the `finish` path; give the event loop a turn. */
const tick = () => new Promise((r) => setTimeout(r, 20));

describe("v1 Idempotency-Key", () => {
  it("a read never touches the store", async () => {
    const res = await send("GET");
    expect(res.status).toBe(201);
    expect(rec.rpcs()).toEqual([]);
  });

  it("a POST without a key is refused before it runs", async () => {
    const res = await send("POST");
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("idempotency_key_required");
    expect(handlerRuns).toBe(0);
  });

  it("a key with spaces or over 255 characters is refused", async () => {
    expect((await send("POST", { "idempotency-key": "has space" })).status).toBe(400);
    expect((await send("POST", { "idempotency-key": "k".repeat(256) })).status).toBe(400);
    expect(handlerRuns).toBe(0);
  });

  it("a PATCH without a key runs unprotected, as naturally repeatable writes may", async () => {
    expect((await send("PATCH")).status).toBe(201);
    expect(rec.rpcs()).toEqual([]);
  });

  it("a claimed key runs the write once and stores its answer before sending it", async () => {
    const res = await send("POST", { "idempotency-key": "k-1" });
    expect(res.status).toBe(201);
    expect(handlerRuns).toBe(1);
    const calls = rec.rpcs();
    expect(calls.map((c) => c.fn)).toEqual(["api_idempotency_claim", "api_idempotency_complete"]);
    expect(calls[0]!.args).toMatchObject({
      p_org_id: "org-1", p_principal_kind: "api_key", p_principal_id: "key-1", p_key: "k-1", p_method: "POST", p_path: "/v1/things",
      p_hash: requestHash("POST", "/v1/things", Buffer.from(JSON.stringify({ name: "x" }))),
    });
    expect(calls[1]!.args).toMatchObject({ p_key: "k-1", p_status: 201, p_body: { data: { id: "t-1" } } });
  });

  it("a signed-in person's key is theirs, not the org's", async () => {
    await fetch(`${base}/v1/things`, { method: "POST", headers: { "content-type": "application/json", "idempotency-key": "k" }, body: "{}" });
    expect(rec.rpcs()[0]!.args).toMatchObject({ p_principal_kind: "session", p_principal_id: "u-1" });
  });

  it("a replay returns the first answer, marked, without running the write", async () => {
    outcome = { outcome: "replay", response_status: 201, response_body: { data: { id: "first" } } };
    const res = await send("POST", { "idempotency-key": "k-1" });
    expect(res.status).toBe(201);
    expect(res.headers.get("idempotent-replayed")).toBe("true");
    expect(await res.json()).toEqual({ data: { id: "first" } });
    expect(handlerRuns).toBe(0);
  });

  it("a replay of an empty answer is empty", async () => {
    outcome = { outcome: "replay", response_status: 204, response_body: null };
    const res = await send("DELETE", { "idempotency-key": "k-1" });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
  });

  it("in progress is 409 with Retry-After; a reused key is 422; neither runs the write", async () => {
    outcome = { outcome: "in_progress", response_status: null, response_body: null };
    const busy = await send("POST", { "idempotency-key": "k-1" });
    expect([busy.status, busy.headers.get("retry-after"), ((await busy.json()) as { error: { code: string } }).error.code]).toEqual([409, "1", "idempotency_in_progress"]);
    outcome = { outcome: "mismatch", response_status: null, response_body: null };
    const reused = await send("POST", { "idempotency-key": "k-1" });
    expect([reused.status, ((await reused.json()) as { error: { code: string } }).error.code]).toEqual([422, "idempotency_key_reused"]);
    expect(handlerRuns).toBe(0);
  });

  it("a 5xx releases the key instead of storing it", async () => {
    handlerStatus = 502;
    expect((await send("POST", { "idempotency-key": "k-1" })).status).toBe(502);
    expect(rec.rpcs().map((c) => c.fn)).toEqual(["api_idempotency_claim", "api_idempotency_release"]);
  });

  it("an answer sent without a body (204) is still recorded", async () => {
    handlerStatus = 204;
    expect((await send("DELETE", { "idempotency-key": "k-1" })).status).toBe(204);
    await tick();
    expect(rec.rpcs().map((c) => c.fn)).toEqual(["api_idempotency_claim", "api_idempotency_complete"]);
    expect(rec.rpcs()[1]!.args).toMatchObject({ p_status: 204, p_body: null });
  });

  it("when the store cannot be reached the write is not run (503)", async () => {
    outcome = { error: { message: "down" } };
    const res = await send("POST", { "idempotency-key": "k-1" });
    expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([503, "unavailable"]);
    expect(handlerRuns).toBe(0);
  });

  it("the hash changes with the method, the path and every byte of the body", () => {
    const h = requestHash("POST", "/v1/a", Buffer.from("{}"));
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(requestHash("PUT", "/v1/a", Buffer.from("{}"))).not.toBe(h);
    expect(requestHash("POST", "/v1/b", Buffer.from("{}"))).not.toBe(h);
    expect(requestHash("POST", "/v1/a", Buffer.from("{ }"))).not.toBe(h);
  });
});
