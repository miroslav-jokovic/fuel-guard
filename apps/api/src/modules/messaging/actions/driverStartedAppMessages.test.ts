import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { recordDriverStartedAppMessages } from "./driverStartedAppMessages.js";

/**
 * D-RW83 slice 1: a message a driver starts in the app reaches the ledger. What it can get wrong: record an office
 * user's message as the driver's, record a reply the settle pass already recorded (and so lose its `in_reply_to`),
 * keep a link, record a deleted message, or read another org. Ids and words are invented.
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const DRIVER_USER = "33333333-3333-4333-8333-333333333333";
const OFFICE_USER = "44444444-4444-4444-8444-444444444444";
const THREAD = "88888888-8888-4888-8888-888888888888";
const M_NEW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const M_OLD = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const M_OFFICE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const M_REPLY = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const NOW = new Date("2026-12-11T15:30:00Z");

const world = (o: { recorded?: string[]; drivers?: unknown[] } = {}) => createSupabaseRecorder({
  tables: {
    messages: [
      { id: M_NEW, thread_id: THREAD, sender_user_id: DRIVER_USER, body: "trailer tire blew, pics https://x.co/p/2", created_at: "2026-12-11T15:20:00Z" },
      { id: M_REPLY, thread_id: THREAD, sender_user_id: DRIVER_USER, body: "ok", created_at: "2026-12-11T15:10:00Z" },
      { id: M_OFFICE, thread_id: THREAD, sender_user_id: OFFICE_USER, body: "how is it going?", created_at: "2026-12-11T15:05:00Z" },
      { id: M_OLD, thread_id: THREAD, sender_user_id: DRIVER_USER, body: "truck wont start", created_at: "2026-12-11T15:00:00Z" },
    ],
    thread_participants: [{ thread_id: THREAD, user_id: DRIVER_USER }],
    communications: (o.recorded ?? [`driver_app:${M_REPLY}`]).map((k) => ({ dedup_key: k })),
    drivers: o.drivers ?? [{ id: DRIVER, user_id: DRIVER_USER }],
  },
  rpc: { record_communication: "comm-1" },
});
const ledger = (rec: ReturnType<typeof createSupabaseRecorder>) =>
  rec.rpcs().filter((c) => c.fn === "record_communication").map((c) => c.args as Record<string, unknown>);

describe("recordDriverStartedAppMessages (D-RW83 slice 1)", () => {
  it("records each driver-started message once, oldest first, as inbound with no in_reply_to and links redacted", async () => {
    const rec = world();
    const out = await recordDriverStartedAppMessages(rec.client, ORG, NOW);
    expect(out).toEqual([{ orgId: ORG, driverId: DRIVER, communicationId: "comm-1" }, { orgId: ORG, driverId: DRIVER, communicationId: "comm-1" }]);
    const rows = ledger(rec);
    expect(rows.map((r) => r.p_dedup_key)).toEqual([`driver_app:${M_OLD}`, `driver_app:${M_NEW}`]);
    for (const r of rows) {
      expect(r).toMatchObject({ p_org: ORG, p_channel: "driver_app", p_direction: "inbound", p_driver_id: DRIVER, p_in_reply_to: null, p_author_kind: "counterpart", p_provider: "silvicom" });
    }
    expect(rows[1]!.p_body).toBe("trailer tire blew, pics https://x.co/[link]");
    expect(rows.some((r) => r.p_dedup_key === `driver_app:${M_OFFICE}`)).toBe(false);
    expect(rows.some((r) => r.p_dedup_key === `driver_app:${M_REPLY}`)).toBe(false);
    expect(rec.forTable("messages")[0]!.ops).toContainEqual({ method: "is", args: ["deleted_at", null] });
    expect(rec.forTable("thread_participants")[0]!.ops).toContainEqual({ method: "eq", args: ["role", "driver"] });
    expectOrgScoped(rec, ORG);
  });

  it("a driver login with no driver record is skipped; nothing new means no write at all", async () => {
    const none = world({ drivers: [] });
    expect(await recordDriverStartedAppMessages(none.client, ORG, NOW)).toEqual([]);
    expect(ledger(none)).toEqual([]);

    const done = world({ recorded: [`driver_app:${M_NEW}`, `driver_app:${M_OLD}`, `driver_app:${M_REPLY}`] });
    expect(await recordDriverStartedAppMessages(done.client, ORG, NOW)).toEqual([]);
    expect(done.forTable("drivers")).toHaveLength(0);
  });

  it("a failed read throws, so the tick logs it instead of recording a partial picture", async () => {
    const rec = createSupabaseRecorder({ tables: { messages: { data: null, error: { message: "boom" } } } });
    await expect(recordDriverStartedAppMessages(rec.client, ORG, NOW)).rejects.toThrow("messages: boom");
  });
});
