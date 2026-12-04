import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_REGISTRY, type DriverSendOutcome } from "@silvicom/shared";
import { createSupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import { driverLineTexter } from "../driverLine.js";
import { notifyDriver } from "./notifyDriver.js";

/**
 * `messaging.notify_driver` (D-ORC65, D-ORC55; ORC-CN0): one message id, app + SMS together, each through its own
 * action, with an outcome per channel and `reached` when either sent. The two channel actions are proven in their
 * own files; here, only how they are composed.
 */
const sends = vi.hoisted(() => ({ app: vi.fn(), sms: vi.fn() }));
vi.mock("./messageDriver.js", () => ({ messageDriver: sends.app }));
vi.mock("./textDriver.js", () => ({ textDriver: sends.sms }));

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const MESSAGE = "55555555-5555-4555-8555-555555555555";
const COMM = "66666666-6666-4666-8666-666666666666";
const input = { driverId: DRIVER, messageId: MESSAGE, templateKey: "idling.first", text: "Silvicom: truck 765 has idled 40 min while parked. If you don't need the engine, please turn it off. Reply STOP to end." };
const env = testEnv({});
const texter = driverLineTexter(async () => ["America/Chicago"]);
const run = () => notifyDriver(createSupabaseRecorder({ tables: {} }).client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: "worker:idling" }, input);
const answer = (o: DriverSendOutcome) => async () => o;

beforeEach(() => {
  sends.app.mockReset();
  sends.sms.mockReset();
});

describe("messaging.notify_driver", () => {
  it("is the worker's action: approval none, the text's length, registered beside the two people's actions", () => {
    const a = ACTION_REGISTRY["messaging.notify_driver"]!;
    expect(a.approval).toBe("none");
    expect(ACTION_REGISTRY["messaging.message_driver"]!.approval).toBe("user_confirm");
    expect(ACTION_REGISTRY["messaging.text_driver"]!.approval).toBe("user_confirm");
    expect(a.input.safeParse({ ...input, text: "x".repeat(1601) }).success).toBe(false);
  });

  it("sends both channels under the one message id, and is reached when only the text went (no app, the usual case)", async () => {
    sends.app.mockImplementation(answer({ outcome: "refused", reason: "no_app_login", communicationId: null }));
    sends.sms.mockImplementation(answer({ outcome: "sent", communicationId: COMM }));
    expect(await run()).toEqual({
      app: { outcome: "refused", reason: "no_app_login", communicationId: null },
      sms: { outcome: "sent", replayed: false, communicationId: COMM },
      reached: true,
    });
    expect(sends.app.mock.calls[0]![2]).toMatchObject({ messageId: MESSAGE, driverId: DRIVER });
    expect(sends.sms.mock.calls[0]![4]).toMatchObject({ messageId: MESSAGE, driverId: DRIVER });
  });

  it("still texts when the app message was posted: together, not app-then-text", async () => {
    sends.app.mockImplementation(answer({ outcome: "sent", communicationId: COMM }));
    sends.sms.mockImplementation(answer({ outcome: "held", reason: "quiet_hours", communicationId: null }));
    const r = await run();
    expect(sends.sms).toHaveBeenCalledTimes(1);
    expect(r.sms).toEqual({ outcome: "held", reason: "quiet_hours", communicationId: null });
    expect(r.reached).toBe(true);
  });

  it("is not reached when neither went; an opt-out is a refusal, never a failure to retry", async () => {
    sends.app.mockImplementation(answer({ outcome: "opted_out", category: "idling", communicationId: null }));
    sends.sms.mockImplementation(answer({ outcome: "refused", reason: "not_agreed", communicationId: null }));
    expect(await run()).toMatchObject({ app: { outcome: "refused", reason: "opted_out" }, sms: { outcome: "refused", reason: "not_agreed" }, reached: false });
  });

  it("a replay of both answers sent-and-replayed, so the runner hears it went and sends nothing new", async () => {
    sends.app.mockImplementation(answer({ outcome: "replayed", communicationId: COMM }));
    sends.sms.mockImplementation(answer({ outcome: "replayed", communicationId: COMM }));
    const r = await run();
    expect(r.app).toEqual({ outcome: "sent", replayed: true, communicationId: COMM });
    expect(r.reached).toBe(true);
  });

  it("a throw on the app does not cost the driver the text; nothing went, so that channel is held to try again", async () => {
    sends.app.mockRejectedValue(new Error("messages: down"));
    sends.sms.mockImplementation(answer({ outcome: "sent", communicationId: COMM }));
    const r = await run();
    expect(r.app).toEqual({ outcome: "held", reason: "error_before_send", communicationId: null });
    expect(r.sms.outcome).toBe("sent");
  });

  it("an uncertain text does not count as reached", async () => {
    sends.app.mockImplementation(answer({ outcome: "refused", reason: "no_live_app", communicationId: null }));
    sends.sms.mockImplementation(answer({ outcome: "uncertain", communicationId: COMM }));
    expect((await run()).reached).toBe(false);
  });

  it("refuses a worker message whose template key names no case category (B5): a category STOP must be able to stop it", () => {
    const a = ACTION_REGISTRY["messaging.notify_driver"]!;
    expect(a.input.safeParse({ ...input, templateKey: undefined }).success).toBe(false);
    expect(a.input.safeParse({ ...input, templateKey: "invite.first" }).success).toBe(false);
    expect(a.input.safeParse(input).success).toBe(true);
  });
});
