import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `/api/idle/text-settings` — the Off / Watch / On switch (IDLE-TEXTS-PLAN IT5, D-IT7). What only this
 * door can prove: On is refused while the driver number is not set up (it is only after the carriers
 * approve its filing, D-IT10), every change is audited with the old and the new mode, and only whoever
 * may manage Settings › Notifications reaches it.
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const env = loadEnv({ NODE_ENV: "test", SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") } as NodeJS.ProcessEnv);

const holder = vi.hoisted(() => ({ client: null as unknown, lineReady: false }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));
vi.mock("../../../lib/sms.js", async (orig) => ({ ...(await orig<object>()), smsConfigured: (_env: unknown, line?: string) => line === "drivers" && holder.lineReady }));

const who = (role: string): AuthContext => ({ userId: `u-${role}`, email: `${role}@x.test`, orgId: ORG, role: role as AuthContext["role"] });

let server: Server;
let baseUrl = "";
let rec: SupabaseRecorder;

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const app = createApp(env);
  app.locals.verifyToken = async (token: string): Promise<AuthContext> => who(token);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(async () => {
  vi.restoreAllMocks();
  await closeTestServer(server);
});

beforeEach(() => {
  holder.lineReady = false;
  rec = createSupabaseRecorder({ tables: { idle_text_settings: [{ mode: "watch", updated_by: null, updated_at: "2026-12-01T18:00:00Z" }], audit_logs: [] } });
  holder.client = rec.client;
});

const call = (role: string, method: "GET" | "PUT", body?: unknown) =>
  fetch(`${baseUrl}/api/idle/text-settings`, {
    method,
    headers: { "content-type": "application/json", Authorization: `Bearer ${role}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

describe("the idle-text switch (/api/idle/text-settings, D-IT7)", () => {
  it("says the mode and whether the driver number is set up", async () => {
    const res = await call("admin", "GET");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ mode: "watch", lineReady: false });
    expectOrgScoped(rec, ORG);
  });

  it("refuses On while the driver number is not set up, and saves nothing", async () => {
    const res = await call("admin", "PUT", { mode: "on" });
    expect(res.status).toBe(409);
    expect(rec.writes()).toEqual([]);
  });

  it("saves On once the number is set up, and audits the old and the new mode", async () => {
    holder.lineReady = true;
    const res = await call("admin", "PUT", { mode: "on" });
    expect(res.status).toBe(200);
    expect(rec.writtenRows("idle_text_settings")[0]).toMatchObject({ org_id: ORG, mode: "on", updated_by: "u-admin" });
    expect(rec.writtenRows("audit_logs")[0]).toMatchObject({ org_id: ORG, action: "settings.idle_texts_saved", meta: { before: { mode: "watch" }, after: { mode: "on" } } });
    expectOrgScoped(rec, ORG);
  });

  it("lets Off and Watch be chosen without the number, and refuses a mode it does not know", async () => {
    expect((await call("admin", "PUT", { mode: "off" })).status).toBe(200);
    expect((await call("admin", "PUT", { mode: "loud" })).status).toBe(400);
  });

  it("is closed to a person who cannot manage Settings", async () => {
    expect((await call("dispatcher", "PUT", { mode: "off" })).status).toBe(403);
    expect(rec.writes()).toEqual([]);
  });
});
