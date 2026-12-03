import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { driverMessageChoicesResponseSchema, type AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { testEnv } from "../../../testing/testEnv.js";
import { driverLineTexter, messageDriver, textDriver } from "../../messaging/index.js";

/**
 * `/api/me/message-choices` (D-ORC37): the driver stops or resumes one message category for themselves, from
 * the app. The world is stateful for `driver_message_optouts` — a write lands in `facts`, and the next read
 * sees it — so "the actions then send again" is asked of the same facts the route wrote, not of a fixture
 * the test chose.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "11111111-2222-4333-8444-555555555555";
const OTHER_DRIVER = "11111111-2222-4333-8444-666666666666";
const DRIVER_USER = "33333333-3333-4333-8333-333333333333";
const MESSAGE = "55555555-5555-4555-8555-555555555555";
const NOW = new Date("2026-12-02T18:00:00Z"); // noon Central, inside the texting hours

type Fact = { org_id: string; driver_id: string; category: string; state: string; source: string; recorded_at: string };
let facts: Fact[] = [];
let rec: SupabaseRecorder;
let server: Server;
let baseUrl = "";
let role: AuthContext["role"] = "driver";

/**
 * The opt-out table as the database keeps it: an insert lands in `facts`, and a read applies its own `eq` / `in`
 * filters, so a query that forgot `org_id` or `driver_id` would see the wrong rows.
 */
const optouts = (q: RecordedQuery): Record<string, unknown>[] => {
  if (q.write?.method === "insert") {
    for (const r of [q.write.payload].flat()) facts.push(r as Fact);
    return [];
  }
  return facts.filter((r) => q.filters().every(({ col, val }) => (Array.isArray(val) ? val.includes((r as Record<string, unknown>)[col]) : (r as Record<string, unknown>)[col] === val)));
};

function seed(opts: { drivers?: unknown[] } = {}): void {
  rec = createSupabaseRecorder({
    tables: {
      drivers: opts.drivers ?? [{ id: DRIVER }],
      driver_message_optouts: optouts,
      audit_logs: [],
    },
    rpc: (fn) => (fn === "bump_driver_write_counter" ? [{ allowed: true }] : null),
  });
  holder.client = rec.client;
}

const call = async (method: "GET" | "POST", body?: unknown) => {
  const res = await fetch(`${baseUrl}/api/me/message-choices`, {
    method,
    headers: { Authorization: "Bearer t", "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};
const codeOf = (body: Record<string, unknown>) => (body.error as { code?: unknown } | undefined)?.code;

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (): Promise<AuthContext> => ({ userId: DRIVER_USER, email: "d@x.test", orgId: ORG, role } as AuthContext);
  await new Promise<void>((done) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
});
afterAll(async () => closeTestServer(server));
afterEach(() => {
  facts = [];
  role = "driver";
  vi.restoreAllMocks();
});

describe("/api/me/message-choices (D-ORC37)", () => {
  it("refuses a choice naming another driver's id, and writes nothing", async () => {
    seed();
    const res = await call("POST", { driverId: OTHER_DRIVER, category: "idling", state: "opted_out" });
    expect(res.status).toBe(403);
    expect(codeOf(res.body)).toBe("not_your_driver_record");
    expect(rec.writes()).toEqual([]);
  });

  it("refuses a login with no active driver record, and anybody who is not a driver", async () => {
    seed({ drivers: [] });
    const none = await call("POST", { driverId: DRIVER, category: "idling", state: "opted_out" });
    expect(none.status).toBe(404);
    expect(codeOf(none.body)).toBe("no_driver_record");
    expect(rec.writes()).toEqual([]);

    role = "dispatcher";
    seed();
    expect((await call("GET")).status).toBe(403);
    expect((await call("POST", { driverId: DRIVER, category: "idling", state: "opted_out" })).status).toBe(403);
    expect(rec.writes()).toEqual([]);
  });

  it("reads every category for the token's own driver, and names that driver", async () => {
    facts = [{ org_id: ORG, driver_id: DRIVER, category: "safety", state: "opted_out", source: "sms_stop", recorded_at: "2026-12-01T10:00:00Z" }];
    seed();
    const res = await call("GET");
    expect(res.status).toBe(200);
    const body = driverMessageChoicesResponseSchema.parse(res.body);
    expect(body.driverId).toBe(DRIVER);
    expect(body.choices.find((c) => c.category === "safety")).toEqual({ category: "safety", receiving: false, stoppedBy: "text", since: "2026-12-01T10:00:00Z" });
    expect(body.choices.filter((c) => c.receiving).map((c) => c.category)).toEqual(["maintenance", "compliance", "route", "idling"]);
    expectOrgScoped(rec, ORG);
  });

  it("stopping writes one driver_app fact on every channel, audited; a second tap writes nothing", async () => {
    seed();
    const res = await call("POST", { driverId: DRIVER, category: "idling", state: "opted_out" });
    expect(res.status).toBe(200);
    expect(rec.writtenRows("driver_message_optouts")).toEqual([
      expect.objectContaining({ org_id: ORG, driver_id: DRIVER, category: "idling", channel: "all", state: "opted_out", source: "driver_app" }),
    ]);
    expect(rec.writtenRows("audit_logs")).toEqual([expect.objectContaining({ org_id: ORG, action: "driver.message_category_stopped" })]);
    expectOrgScoped(rec, ORG);

    seed();
    const again = await call("POST", { driverId: DRIVER, category: "idling", state: "opted_out" });
    expect(again.status).toBe(200);
    expect(driverMessageChoicesResponseSchema.parse(again.body).choices.find((c) => c.category === "idling"))
      .toMatchObject({ receiving: false, stoppedBy: "app" });
    expect(rec.writes()).toEqual([]);
  });

  it("resuming writes a resumed row, and both driver actions then send again", async () => {
    const env = testEnv({ SMS_PROVIDER: "telnyx", TELNYX_API_KEY: "k", TELNYX_DRIVERS_FROM: "+13125559999" });
    const texter = driverLineTexter(async () => "America/Chicago");
    const ctx = { orgId: ORG, policyRef: "policy:idling", now: NOW };
    const text = "Truck 765 has idled 40 min — please shut it down.";
    const actions = () => createSupabaseRecorder({
      tables: {
        driver_message_optouts: optouts,
        communications: [],
        drivers: [{ id: DRIVER, user_id: DRIVER_USER, phone: "(312) 555-0100" }],
        device_push_tokens: [{ user_id: DRIVER_USER, last_seen_at: "2026-12-02T12:00:00Z" }],
        memberships: [],
        thread_participants: [],
        messages: [],
        driver_text_numbers: [{ id: "n1", stopped_at: null }],
      },
      rpc: (fn) => (fn === "record_communication" ? "comm-1" : fn === "emit_notification" ? "n" : fn === "record_communication_event" ? "ev" : null),
    }).client;
    const send = async () => ({
      app: await messageDriver(actions(), ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey: "idling.app.first" }),
      sms: await textDriver(actions(), env, texter, ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey: "idling.text.first" }),
    });

    // The driver stopped idling reminders from the app; both actions refuse them.
    facts = [{ org_id: ORG, driver_id: DRIVER, category: "idling", state: "opted_out", source: "driver_app", recorded_at: "2026-12-01T10:00:00Z" }];
    expect(await send()).toEqual({
      app: { outcome: "opted_out", category: "idling", communicationId: null },
      sms: { outcome: "opted_out", category: "idling", communicationId: null },
    });

    seed();
    const res = await call("POST", { driverId: DRIVER, category: "idling", state: "resumed" });
    expect(res.status).toBe(200);
    expect(rec.writtenRows("driver_message_optouts")).toEqual([
      expect.objectContaining({ org_id: ORG, driver_id: DRIVER, category: "idling", channel: "all", state: "resumed", source: "driver_app" }),
    ]);
    expect(rec.writtenRows("audit_logs")).toEqual([expect.objectContaining({ action: "driver.message_category_resumed" })]);
    expect(driverMessageChoicesResponseSchema.parse(res.body).choices.find((c) => c.category === "idling")).toMatchObject({ receiving: true });

    // Telnyx, from here on: the route call above went through the real fetch.
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ data: { id: "tx-1" } }), { status: 200 }));
    const after = await send();
    expect(after.app).toMatchObject({ outcome: "sent" });
    expect(after.sms).toMatchObject({ outcome: "sent" });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
