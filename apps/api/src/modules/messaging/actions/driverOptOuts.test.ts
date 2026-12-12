import { afterEach, describe, expect, it, vi } from "vitest";
import { idleMessageTemplateKey } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import { driverLineTexter } from "../driverLine.js";
import { recordDriverLineInbound } from "./driverMessageFacts.js";
import { messageDriver } from "./messageDriver.js";
import { textDriver } from "./textDriver.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const DRIVER_USER = "33333333-3333-4333-8333-333333333333";
const MESSAGE = "55555555-5555-4555-8555-555555555555";
const COMM = "66666666-6666-4666-8666-666666666666";
const NOW = new Date("2026-12-02T18:00:00Z"); // noon Central, inside the texting hours
const env = testEnv({ SMS_PROVIDER: "telnyx", TELNYX_API_KEY: "k", TELNYX_DRIVERS_FROM: "+13125559999" });
const texter = driverLineTexter(async () => ["America/Chicago"]);
const ctx = { orgId: ORG, carrier: "Silvicom Inc", policyRef: "policy:idling", now: NOW };
const text = "Truck 765 has idled 40 min — please shut it down.";

type Fact = { category: string; state: "opted_out" | "resumed"; source: string; recorded_at: string };
const stopped = (category: string, at = "2026-12-01T10:00:00Z", source = "sms_stop"): Fact => ({ category, state: "opted_out", source, recorded_at: at });

function world(facts: Fact[], opts: { prior?: boolean } = {}) {
  return createSupabaseRecorder({
    tables: {
      driver_message_optouts: facts.map((f) => ({ driver_id: DRIVER, ...f })),
      communications: opts.prior ? [{ id: COMM }] : [],
      // B3: a text already sent carries its claim (`send:attempt`); a row alone is not a send.
      communication_events: opts.prior ? [{ id: "ev-claim" }] : [],
      drivers: [{ id: DRIVER, user_id: DRIVER_USER, phone: "(312) 555-0100" }],
      device_push_tokens: [{ user_id: DRIVER_USER, last_seen_at: "2026-12-02T12:00:00Z" }],
      memberships: [],
      thread_participants: [],
      messages: [],
      driver_text_numbers: [{ id: "n1", stopped_at: null }],
      driver_contact_consents: [{ org_id: ORG, driver_id: DRIVER, phone: "+13125550100", channel: "texts", state: "granted", method: "verbal", recorded_at: "2026-12-01T00:00:00Z" }],
    },
    rpc: (fn) => (fn === "record_communication" ? COMM : fn === "emit_notification" ? "n" : fn === "record_communication_event" ? "ev" : null),
  });
}

const telnyx = () => vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ data: { id: "tx-1" } }), { status: 200 }));
afterEach(() => vi.restoreAllMocks());

describe("a driver's category opt-out (D-ORC37, ORC-M4)", () => {
  it("a category opt-out silences app and SMS for that category only", async () => {
    const f = telnyx();
    const app = world([stopped("safety")]);
    expect(await messageDriver(app.client, ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey: "safety.app.first" }))
      .toEqual({ outcome: "opted_out", category: "safety", communicationId: null });
    expect(app.writes()).toHaveLength(0);
    expect(app.rpcs()).toEqual([]);
    expectOrgScoped(app, ORG);

    const sms = world([stopped("safety")]);
    expect(await textDriver(sms.client, env, texter, ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey: "safety.text.first" }))
      .toEqual({ outcome: "opted_out", category: "safety", communicationId: null });
    expect(f).not.toHaveBeenCalled();
    expectOrgScoped(sms, ORG);

    // Another category to the same driver goes out on both channels.
    const otherApp = world([stopped("safety")]);
    expect(await messageDriver(otherApp.client, ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey: "maintenance.app.first" }))
      .toMatchObject({ outcome: "sent" });
    const otherSms = world([stopped("safety")]);
    expect(await textDriver(otherSms.client, env, texter, ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey: "route.text.first" }))
      .toMatchObject({ outcome: "sent" });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it("the newest fact decides: a category the driver resumed is messaged again", async () => {
    const rec = world([stopped("safety", "2026-12-01T10:00:00Z"), { category: "safety", state: "resumed", source: "sms_start", recorded_at: "2026-12-01T11:00:00Z" }]);
    expect(await messageDriver(rec.client, ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey: "safety.app.first" }))
      .toMatchObject({ outcome: "sent" });
  });

  it("an uncategorised message (an office or training key, or none) reads no opt-out at all", async () => {
    for (const templateKey of [null, "invite", "follow_up_urgent", "idle.app.first"]) {
      const rec = world([stopped("safety")]);
      await messageDriver(rec.client, ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey });
      expect(rec.queries.map((q) => q.table)).not.toContain("driver_message_optouts");
    }
  });

  it("a message already in the ledger is a replay and answers as one, even after the driver opted out", async () => {
    const f = telnyx();
    const sms = world([stopped("safety")], { prior: true });
    expect(await textDriver(sms.client, env, texter, ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey: "safety.text.first" }))
      .toEqual({ outcome: "replayed", communicationId: COMM });
    expect(f).not.toHaveBeenCalled();

    const app = world([stopped("safety")], { prior: true });
    const r = await messageDriver(app.client, ctx, { driverId: DRIVER, messageId: MESSAGE, text, templateKey: "safety.app.first" });
    expect(r.outcome).not.toBe("opted_out");
    expect(app.queries.map((q) => q.table)).not.toContain("driver_message_optouts");
  });
});

describe("the driver line's STOP and START move the category opt-outs (D-ORC37)", () => {
  const lineWorld = (templateKey: string | null, facts: Fact[] = []) =>
    createSupabaseRecorder({
      tables: {
        driver_text_numbers: [{ org_id: ORG }],
        drivers: [{ id: DRIVER, phone: "312-555-0100" }],
        communications: [{ id: COMM, occurred_at: "2026-12-02T17:00:00Z", template_key: templateKey }],
        driver_message_optouts: facts.map((f) => ({ driver_id: DRIVER, ...f })),
      },
      rpc: { record_communication_event: "ev" },
    });

  it("a STOP to a categorised text opts the driver out of that category, on every channel, and reports it on the text", async () => {
    const rec = lineWorld("safety.text.first");
    expect((await recordDriverLineInbound(rec.client, "+13125550100", "STOP", "stop", "in-1", NOW)).tied).toBe(true);
    expect(rec.writtenRows("driver_message_optouts")).toEqual([
      { org_id: ORG, driver_id: DRIVER, category: "safety", channel: "all", state: "opted_out", source: "sms_stop", recorded_at: NOW.toISOString() },
    ]);
    expect(rec.rpcs().map((c) => (c.args as Record<string, unknown>).p_kind)).toEqual(["opted_out"]);
    expectOrgScoped(rec, ORG, { exempt: ["driver_text_numbers"] });
  });

  it("a STOP reply to an idling text opts the driver out of idling messages", async () => {
    // The key both idle senders write (IDLE-TEXTS' `sendIdleText` and the idling playbook): before 2026-12-03 it
    // was `idle_text_first`, which `driverMessageCategory` reads as uncategorised, and this STOP recorded nothing.
    const rec = lineWorld(idleMessageTemplateKey("first"));
    expect((await recordDriverLineInbound(rec.client, "+13125550100", "STOP", "stop", "in-5", NOW)).tied).toBe(true);
    expect(rec.writtenRows("driver_message_optouts")).toEqual([
      { org_id: ORG, driver_id: DRIVER, category: "idling", channel: "all", state: "opted_out", source: "sms_stop", recorded_at: NOW.toISOString() },
    ]);
    expectOrgScoped(rec, ORG, { exempt: ["driver_text_numbers"] });
  });

  it("a STOP to an uncategorised text, or a STOP said twice, records no new opt-out (the number's own STOP still stands)", async () => {
    const plain = lineWorld("invite");
    await recordDriverLineInbound(plain.client, "+13125550100", "STOP", "stop", "in-2", NOW);
    expect(plain.writtenRows("driver_message_optouts")).toEqual([]);

    const twice = lineWorld("safety.text.first", [stopped("safety")]);
    await recordDriverLineInbound(twice.client, "+13125550100", "STOP", "stop", "in-3", NOW);
    expect(twice.writtenRows("driver_message_optouts")).toEqual([]);
  });

  it("a START resumes what the line's STOP opted out of, and leaves an opt-out from the app's own control", async () => {
    const rec = lineWorld(null, [stopped("safety"), stopped("route", "2026-12-01T10:00:00Z", "driver_app")]);
    expect((await recordDriverLineInbound(rec.client, "+13125550100", "START", "start", "in-4", NOW)).tied).toBe(true);
    expect(rec.writtenRows("driver_message_optouts")).toEqual([
      { org_id: ORG, driver_id: DRIVER, category: "safety", channel: "all", state: "resumed", source: "sms_start", recorded_at: NOW.toISOString() },
    ]);
    expectOrgScoped(rec, ORG, { exempt: ["driver_text_numbers"] });
  });
});
