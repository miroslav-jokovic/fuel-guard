import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { loadActionResponseSchema, type AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * The driver's load routes through the real `/api/me` mount (T1 N-9, D-MK21): the outbox decides retry,
 * park or done from the status and the code, so every refusal must carry one, and late evidence must
 * be a 200.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));
const queue = vi.hoisted(() => ({ dispatchJob: vi.fn(async () => ({ jobId: "job-1" })) }));
vi.mock("../../../queue/dispatch.js", () => queue);

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "11111111-2222-4333-8444-555555555555";
const LOAD = "22222222-2222-4333-8444-000000000001";
const STOP = "33333333-2222-4333-8444-000000000001";
const ACTION = "66666666-2222-4333-8444-000000000001";

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

function seed(rpc: Record<string, unknown>, drivers: unknown[] = [{ id: DRIVER }]): void {
  rec = createSupabaseRecorder({
    tables: { drivers, loads: [], organizations: [], audit_logs: [] },
    rpc: (fn: string) => (fn in rpc ? rpc[fn] : fn === "driver_visible_tms_load_ids" ? [] : null),
  });
  holder.client = rec.client;
}

const post = async (path: string, body: unknown) => {
  const res = await fetch(`${baseUrl}/api/me${path}`, {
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

const codeOf = (body: Record<string, unknown>) => (body.error as { code?: unknown } | undefined)?.code;

describe("/api/me/loads actions (T1 N-9)", () => {
  it("every refusal carries a code", async () => {
    const refusals: Array<[string, unknown, Record<string, unknown>, unknown[]?]> = [
      [`/loads/${LOAD}/start`, {}, { driver_start_load: { error: { code: "DL013", message: "x" } } }],
      [`/loads/${LOAD}/accept`, {}, { driver_accept_load: { error: { code: "DL014", message: "x" } } }],
      [`/loads/${LOAD}/stops/${STOP}`, { status: "arrived", action_id: ACTION }, { driver_complete_stop: { error: { code: "DL012", message: "x" } } }],
      [`/loads/${LOAD}/stops/${STOP}`, { status: "flying" }, {}],
      [`/loads/${LOAD}/acknowledge`, { action_id: ACTION }, {}, []],
    ];
    for (const [path, body, rpc, drivers] of refusals) {
      seed(rpc, drivers);
      const res = await post(path, body);
      expect(res.status, path).toBeGreaterThanOrEqual(400);
      expect(typeof codeOf(res.body), `${path} ${JSON.stringify(res.body)}`).toBe("string");
    }
  });

  it("Got it without an action id is 422 action_id_required", async () => {
    seed({ driver_acknowledge_load: { error: { code: "DL015", message: "action id required" } } });
    const res = await post(`/loads/${LOAD}/acknowledge`, {});
    expect(res.status).toBe(422);
    expect(codeOf(res.body)).toBe("action_id_required");
    expect(rec.rpcs().find((c) => c.fn === "driver_acknowledge_load")?.args).toMatchObject({ p_action_id: null });
  });

  it("Got it answers the load and what the function did", async () => {
    seed({ driver_acknowledge_load: { status: "recorded" } });
    const res = await post(`/loads/${LOAD}/acknowledge`, { action_id: ACTION });
    expect(res.status).toBe(200);
    expect(loadActionResponseSchema.parse(res.body)).toEqual({ load: null, status: "recorded" });
  });

  it("Running late passes the stop, time and reason to 0711's function, and maps its refusals (DF-10)", async () => {
    const eta = new Date(Date.now() + 2 * 3_600_000).toISOString();
    seed({ driver_report_late: { status: "recorded" } });
    const ok = await post(`/loads/${LOAD}/late`, { action_id: ACTION, stop_id: STOP, eta, reason: "traffic" });
    expect(ok.status).toBe(200);
    expect(rec.rpcs().find((c) => c.fn === "driver_report_late")?.args).toMatchObject({ p_stop: STOP, p_eta: eta, p_reason: "traffic", p_action_id: ACTION });
    seed({ driver_report_late: { error: { code: "DL016", message: "x" } } });
    const done = await post(`/loads/${LOAD}/late`, { action_id: ACTION, stop_id: STOP, eta, reason: "traffic" });
    expect([done.status, codeOf(done.body)]).toEqual([409, "stop_finished"]);
    seed({ driver_report_late: { error: { code: "DL017", message: "x" } } });
    const refused = await post(`/loads/${LOAD}/late`, { action_id: ACTION, stop_id: STOP, eta, reason: "traffic" });
    expect([refused.status, codeOf(refused.body)]).toEqual([422, "late_refused"]);
    seed({});
    const bad = await post(`/loads/${LOAD}/late`, { action_id: ACTION, stop_id: STOP, eta, reason: "breakdown" });
    expect(bad.status).toBe(400);
  });

  it("late evidence is a 200, never a 4xx (D-MK20)", async () => {
    seed({ driver_complete_stop: { status: "late_evidence", late_reason: "not_current_driver" } });
    const res = await post(`/loads/${LOAD}/stops/${STOP}`, { status: "completed", action_id: ACTION });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("late_evidence");
  });

  it("a recorded stop with a BOL page queues that stop's read; a refused one, or one with only a trailer photo, queues nothing (LOAD-WIZARD W1)", async () => {
    const photo = (id: string, slot: string) => ({ id, slot, storage_path: `${ORG}/${DRIVER}/${id}.jpg` });
    const BOL = "77777777-2222-4333-8444-000000000001";
    const TRAILER = "77777777-2222-4333-8444-000000000002";

    queue.dispatchJob.mockClear();
    seed({ driver_complete_stop: { status: "recorded" } });
    const ok = await post(`/loads/${LOAD}/stops/${STOP}`, { status: "completed", action_id: ACTION, photos: [photo(BOL, "bol"), photo(TRAILER, "trailer")] });
    expect(ok.status).toBe(200);
    expect(queue.dispatchJob).toHaveBeenCalledTimes(1);
    expect(queue.dispatchJob.mock.calls[0]).toEqual([
      expect.anything(), expect.anything(), "stop_document_read",
      expect.objectContaining({ orgId: ORG, payload: { stopId: STOP, slot: "bol", requestedBy: "u-driver" } }),
    ]);

    queue.dispatchJob.mockClear();
    seed({ driver_add_stop_photos: { status: "photos_added" } });
    expect((await post(`/loads/${LOAD}/stops/${STOP}/photos`, { photos: [photo(BOL, "bol")] })).status).toBe(200);
    expect(queue.dispatchJob).toHaveBeenCalledTimes(1);

    queue.dispatchJob.mockClear();
    seed({ driver_complete_stop: { error: { code: "DL012", message: "x" } } });
    expect((await post(`/loads/${LOAD}/stops/${STOP}`, { status: "completed", action_id: ACTION, photos: [photo(BOL, "bol")] })).status).toBeGreaterThanOrEqual(400);
    seed({ driver_complete_stop: { status: "recorded" } });
    await post(`/loads/${LOAD}/stops/${STOP}`, { status: "completed", action_id: ACTION, photos: [photo(TRAILER, "trailer")] });
    expect(queue.dispatchJob).not.toHaveBeenCalled();
  });
});

describe("GET /api/me/loads/:id/stops/:stopId/read-check (W7c)", () => {
  const get = async () => {
    const res = await fetch(`${baseUrl}/api/me/loads/${LOAD}/stops/${STOP}/read-check`, { headers: { Authorization: "Bearer driver" } });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const world = (access: string, stops: unknown[]) => {
    rec = createSupabaseRecorder({
      tables: { drivers: [{ id: DRIVER }], load_stops: stops, load_stop_photos: [{ id: "p1", slot: "trailer" }] },
      rpc: (fn: string) => (fn === "driver_load_access" ? access : null),
    });
    holder.client = rec.client;
  };

  it("answers the driver's own stop, asking the database's door, and lists only document slots", async () => {
    world("late", [{ id: STOP }]);
    expect(await get()).toEqual({ status: 200, body: { checks: [] } });
    const call = rec.rpcs().find((c) => c.fn === "driver_load_access");
    expect(call?.args).toEqual({ p_org: ORG, p_driver: DRIVER, p_load: LOAD });
  });

  it("refuses a load that is not the driver's, and a stop that is not on the load", async () => {
    world("none", [{ id: STOP }]);
    expect((await get()).status).toBe(404);
    world("current", []);
    expect((await get()).status).toBe(404);
  });
});
