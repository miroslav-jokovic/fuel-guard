import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { driverThreadId } from "./driverThread.js";
import { messageDriver } from "./messageDriver.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const DRIVER_USER = "33333333-3333-4333-8333-333333333333";
const OFFICE_USER = "44444444-4444-4444-8444-444444444444";
const MESSAGE = "55555555-5555-4555-8555-555555555555";
const COMM = "66666666-6666-4666-8666-666666666666";
const NOTIF = "77777777-7777-4777-8777-777777777777";
const NOW = new Date("2026-12-02T15:00:00Z");
const input = { driverId: DRIVER, messageId: MESSAGE, text: "Truck 765 has idled 40 min — please shut it down. https://app.test/l/abc123" };

function world(opts: { userId?: string | null; seen?: string | null; messageError?: unknown; ledgerError?: boolean } = {}) {
  return createSupabaseRecorder({
    tables: {
      drivers: [{ id: DRIVER, user_id: opts.userId === undefined ? DRIVER_USER : opts.userId }],
      device_push_tokens: opts.seen === null ? [] : [{ user_id: DRIVER_USER, last_seen_at: opts.seen ?? "2026-12-01T12:00:00Z" }],
      memberships: [{ user_id: OFFICE_USER, role: "dispatcher" }],
      thread_participants: [],
      messages: opts.messageError ? { data: [], writeError: opts.messageError } : [],
    },
    rpc: (fn) => {
      if (fn === "record_communication") return opts.ledgerError ? { error: { message: "ledger down" } } : COMM;
      if (fn === "emit_notification") return NOTIF;
      if (fn === "record_communication_event") return "ev-1";
      return null;
    },
  });
}

const rpcNames = (rec: ReturnType<typeof world>) => rec.rpcs().map((c) => c.fn);

describe("messaging.message_driver (D-ORC18 amended: our driver app first)", () => {
  it("writes the ledger row first, posts into the driver's standing thread with no human sender, pushes the driver alone, then records sent", async () => {
    const rec = world();
    const r = await messageDriver(rec.client, { orgId: ORG, policyRef: "policy:idling", now: NOW }, input);
    expect(r).toEqual({ outcome: "sent", communicationId: COMM });

    const order = rec.queries.map((q) => q.table).filter((t) => t === "rpc:record_communication" || (t === "messages"));
    expect(order).toEqual(["rpc:record_communication", "messages"]);
    const ledger = rec.rpcs().find((c) => c.fn === "record_communication")!.args as Record<string, unknown>;
    expect(ledger).toMatchObject({
      p_channel: "driver_app", p_counterpart_kind: "driver", p_driver_id: DRIVER, p_first_event: "queued",
      p_provider: "silvicom", p_provider_message_id: MESSAGE, p_dedup_key: `driver_app:${MESSAGE}`,
      p_author_kind: "policy", p_author_ref: "policy:idling",
      p_body: "Truck 765 has idled 40 min — please shut it down. https://app.test/[link]",
    });

    const thread = driverThreadId(ORG, DRIVER);
    expect(rec.writtenRows("message_threads")).toEqual([expect.objectContaining({ id: thread, org_id: ORG, kind: "driver", driver_id: DRIVER })]);
    expect(rec.writtenRows("thread_participants")).toEqual(expect.arrayContaining([
      expect.objectContaining({ user_id: DRIVER_USER, role: "driver" }),
      expect.objectContaining({ user_id: OFFICE_USER, role: "office" }),
    ]));
    // The thread keeps the words as sent; only the ledger redacts the link.
    expect(rec.writtenRows("messages")).toEqual([expect.objectContaining({ id: MESSAGE, thread_id: thread, sender_user_id: null, body: input.text })]);

    const pushes = rec.rpcs().filter((c) => c.fn === "emit_notification").map((c) => c.args as Record<string, unknown>);
    expect(pushes).toHaveLength(1);
    expect(pushes[0]).toMatchObject({ p_user: DRIVER_USER, p_category: "message_received", p_dedupe_key: `message_received:${MESSAGE}` });
    const sent = rec.rpcs().find((c) => c.fn === "record_communication_event")!.args as Record<string, unknown>;
    expect(sent).toMatchObject({ p_kind: "sent", p_event_key: "app:posted", p_detail: { threadId: thread, notificationId: NOTIF } });
    expectOrgScoped(rec, ORG);
  });

  it("the same thread id every time, so two ticks never make two threads", () => {
    expect(driverThreadId(ORG, DRIVER)).toBe(driverThreadId(ORG, DRIVER));
    expect(driverThreadId(ORG, DRIVER)).not.toBe(driverThreadId(ORG, OFFICE_USER));
    expect(driverThreadId(ORG, DRIVER)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("no app login, or no check-in for a week → refused before anything is written (the caller's next channel is SMS)", async () => {
    for (const [opts, reason] of [[{ userId: null }, "no_app_login"], [{ seen: "2026-11-24T14:00:00Z" }, "no_live_app"], [{ seen: null }, "no_live_app"]] as const) {
      const rec = world(opts);
      const r = await messageDriver(rec.client, { orgId: ORG, policyRef: null, now: NOW }, input);
      expect(r).toEqual({ outcome: "refused", reason, communicationId: null });
      expect(rec.writes()).toHaveLength(0);
      expect(rpcNames(rec)).toEqual([]);
    }
  });

  it("a driver of another org is unknown here", async () => {
    const rec = createSupabaseRecorder({ tables: { drivers: [] } });
    expect(await messageDriver(rec.client, { orgId: ORG, policyRef: null, now: NOW }, input)).toEqual({ outcome: "refused", reason: "unknown_driver", communicationId: null });
    expectOrgScoped(rec, ORG);
  });

  it("a replay collides on the message id: nothing posted twice, no second push, no second sent", async () => {
    const rec = world({ messageError: { code: "23505", message: "duplicate key" } });
    const r = await messageDriver(rec.client, { orgId: ORG, policyRef: null, now: NOW }, input);
    expect(r).toEqual({ outcome: "replayed", communicationId: COMM });
    expect(rpcNames(rec)).toEqual(["record_communication"]);
  });

  it("a database error while posting is uncertain — never failed, never retried here", async () => {
    const rec = world({ messageError: { code: "57014", message: "statement timeout" } });
    const r = await messageDriver(rec.client, { orgId: ORG, policyRef: null, now: NOW }, input);
    expect(r).toEqual({ outcome: "uncertain", communicationId: COMM });
    expect(rpcNames(rec)).toEqual(["record_communication"]);
  });

  it("if the ledger cannot record it, nothing is sent (strict pre-send write)", async () => {
    const rec = world({ ledgerError: true });
    await expect(messageDriver(rec.client, { orgId: ORG, policyRef: null, now: NOW }, input)).rejects.toThrow(/ledger down/);
    expect(rec.writtenRows("messages")).toHaveLength(0);
  });
});
