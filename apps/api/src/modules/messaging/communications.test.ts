import { describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { recordCommunication, recordCommunicationEvent } from "./communications.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const MSG = "33333333-3333-4333-8333-333333333333";

const sms = {
  orgId: ORG,
  channel: "sms",
  direction: "outbound",
  counterpartKind: "driver",
  driverId: DRIVER,
  counterpartAddress: "+13125550100",
  body: "Truck 765 has idled 20 minutes.",
  provider: "telnyx",
  dedupKey: "sms_outbox:44444444-4444-4444-8444-444444444444",
  authorKind: "system",
  firstEvent: "sent",
} as const;

describe("recordCommunication", () => {
  it("writes through record_communication with the org and every field", async () => {
    const rec = createSupabaseRecorder({ rpc: { record_communication: MSG } });
    expect(await recordCommunication(rec.client, sms)).toBe(MSG);
    const [call] = rec.rpcs();
    expect(call!.fn).toBe("record_communication");
    expect(call!.args).toMatchObject({
      p_org: ORG, p_driver_id: DRIVER, p_counterpart_id: null, p_channel: "sms", p_first_event: "sent",
      p_dedup_key: sms.dedupKey, p_case_id: null, p_occurred_at: null,
    });
  });

  it("refuses an invalid message before any write, and logs instead of throwing by default", async () => {
    const rec = createSupabaseRecorder({ rpc: { record_communication: MSG } });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await recordCommunication(rec.client, { ...sms, driverId: null })).toBeNull();
    expect(rec.rpcs()).toHaveLength(0);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it("a database error never fails a send that already happened (null, logged)", async () => {
    const rec = createSupabaseRecorder({ rpc: () => ({ data: null, error: { message: "boom" } }) });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await recordCommunication(rec.client, sms)).toBeNull();
    expect(log.mock.calls[0]![0]).toContain("boom");
    log.mockRestore();
  });

  it("strict mode throws, so the orchestrator does not send what it could not record", async () => {
    const rec = createSupabaseRecorder({ rpc: () => ({ data: null, error: { message: "boom" } }) });
    await expect(recordCommunication(rec.client, sms, { strict: true })).rejects.toThrow("boom");
    await expect(recordCommunication(rec.client, { ...sms, dedupKey: "bad" }, { strict: true })).rejects.toThrow("dedupKey");
  });
});

describe("recordCommunicationEvent", () => {
  it("writes through record_communication_event with the org and the event key", async () => {
    const rec = createSupabaseRecorder({ rpc: { record_communication_event: "ev-1" } });
    const id = await recordCommunicationEvent(rec.client, { orgId: ORG, communicationId: MSG, kind: "read", eventKey: "samsara:read" });
    expect(id).toBe("ev-1");
    expect(rec.rpcs()[0]!.args).toMatchObject({ p_org: ORG, p_communication: MSG, p_kind: "read", p_event_key: "samsara:read" });
  });

  it("a repeat (null from the function) is null, not an error", async () => {
    const rec = createSupabaseRecorder({ rpc: { record_communication_event: null } });
    expect(await recordCommunicationEvent(rec.client, { orgId: ORG, communicationId: MSG, kind: "read", eventKey: "samsara:read" })).toBeNull();
  });
});
