import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { driverForPhone, recordEmailSend, recordPushAttempts, recordSmsSend, redactLinks } from "./communicationsSenders.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const OTHER_DRIVER = "33333333-3333-4333-8333-333333333333";
const USER = "44444444-4444-4444-8444-444444444444";
const MSG = "55555555-5555-4555-8555-555555555555";

const recorder = (drivers: unknown[] = []) => createSupabaseRecorder({ tables: { drivers }, rpc: { record_communication: MSG } });
const recorded = (rec: ReturnType<typeof recorder>) => rec.rpcs().filter((c) => c.fn === "record_communication").map((c) => c.args as Record<string, unknown>);

describe("redactLinks — a bearer link never reaches the append-only ledger", () => {
  it("keeps the site, drops the token", () => {
    expect(redactLinks("Finish here: https://app.silvicom360.com/apply/AbCdEf123456789xyz thanks"))
      .toBe("Finish here: https://app.silvicom360.com/[link] thanks");
  });
  it("drops a query string too", () => expect(redactLinks("https://x.co/?t=secret")).toBe("https://x.co/[link]"));
  it("leaves a bare site and plain text alone", () => {
    expect(redactLinks("Visit https://silvicominc.com today")).toBe("Visit https://silvicominc.com today");
    expect(redactLinks("Truck 765, call 312-555-0100")).toBe("Truck 765, call 312-555-0100");
  });
});

describe("recordSmsSend", () => {
  it("records a driver's text with the link redacted, keyed by Telnyx's id", async () => {
    const rec = recorder();
    await recordSmsSend(rec.client, { orgId: ORG, to: "+13125550100", body: "Your link: https://app.test/apply/tok123456789012345678", ok: true, messageId: "tx-1", driverId: DRIVER });
    expect(recorded(rec)[0]).toMatchObject({
      p_org: ORG, p_channel: "sms", p_counterpart_kind: "driver", p_driver_id: DRIVER, p_body: "Your link: https://app.test/[link]",
      p_dedup_key: "telnyx:tx-1", p_first_event: "sent", p_provider_message_id: "tx-1",
    });
  });

  it("an unlock code is recorded as sent, without the code", async () => {
    const rec = recorder();
    await recordSmsSend(rec.client, { orgId: ORG, to: "+13125550100", body: "Your code is 481920", ok: true, driverId: DRIVER, secret: "unlock code" });
    expect(recorded(rec)[0]!.p_body).toBe("[unlock code — not kept]");
  });

  it("a failed send is recorded failed", async () => {
    const rec = recorder();
    await recordSmsSend(rec.client, { orgId: ORG, to: "+13125550100", body: "x", ok: false, driverId: DRIVER });
    expect(recorded(rec)[0]!.p_first_event).toBe("failed");
  });

  it("the number-keyed driver line finds its driver by phone, in this org", async () => {
    const rec = recorder([{ id: DRIVER, phone: "(312) 555-0100" }]);
    await recordSmsSend(rec.client, { orgId: ORG, to: "+13125550100", body: "Idle 20 min", ok: true, messageId: "tx-2" });
    expect(recorded(rec)[0]).toMatchObject({ p_counterpart_kind: "driver", p_driver_id: DRIVER });
    expectOrgScoped(rec, ORG);
  });

  it("two drivers on one number stay unattributed (address), never guessed", async () => {
    const rec = recorder([{ id: DRIVER, phone: "3125550100" }, { id: OTHER_DRIVER, phone: "+1 312 555 0100" }]);
    await recordSmsSend(rec.client, { orgId: ORG, to: "+13125550100", body: "x", ok: true });
    expect(recorded(rec)[0]).toMatchObject({ p_counterpart_kind: "address", p_driver_id: null, p_counterpart_address: "+13125550100" });
  });

  it("an alert text is to an office user, not looked up by phone", async () => {
    const rec = recorder([{ id: DRIVER, phone: "3125550100" }]);
    await recordSmsSend(rec.client, { orgId: ORG, to: "+13125550100", body: "x", ok: true, userId: USER, sourceKey: "notification_deliveries:abc" });
    expect(recorded(rec)[0]).toMatchObject({ p_counterpart_kind: "user", p_counterpart_id: USER, p_dedup_key: "notification_deliveries:abc" });
    expect(rec.queries.some((q) => q.table === "drivers")).toBe(false);
  });
});

it("driverForPhone refuses a number that is not ten digits", async () => {
  expect(await driverForPhone(recorder().client, ORG, "911")).toBeNull();
});

describe("recordEmailSend", () => {
  it("records the applicant's mail with links redacted from subject and text", async () => {
    const rec = recorder();
    await recordEmailSend(rec.client, { orgId: ORG, driverId: DRIVER, to: "a@b.co", subject: "Your application", text: "Open https://app.test/apply/tok", ok: true });
    expect(recorded(rec)[0]).toMatchObject({ p_channel: "email", p_driver_id: DRIVER, p_subject: "Your application", p_body: "Open https://app.test/[link]", p_provider: "brevo" });
  });
});

describe("recordPushAttempts", () => {
  const attempt = (id: string, user: string) => ({ id, org_id: ORG, audience_user_id: user, title: "Load released", body: "Load 4411", category: "load_released" });
  it("records pushes to a driver's login only, ok by ticket", async () => {
    const rec = recorder([{ id: DRIVER, org_id: ORG, user_id: "driver-login" }]);
    await recordPushAttempts(rec.client, [attempt("e1", "driver-login"), attempt("e2", "office-login")], new Set(["e1"]));
    const rows = recorded(rec);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ p_channel: "push", p_driver_id: DRIVER, p_dedup_key: "notification_events:e1", p_first_event: "sent" });
    expectOrgScoped(rec, ORG);
  });
  it("a push whose every ticket failed is recorded failed", async () => {
    const rec = recorder([{ id: DRIVER, org_id: ORG, user_id: "driver-login" }]);
    await recordPushAttempts(rec.client, [attempt("e1", "driver-login")], new Set());
    expect(recorded(rec)[0]!.p_first_event).toBe("failed");
  });
});
