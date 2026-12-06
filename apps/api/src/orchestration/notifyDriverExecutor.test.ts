import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotifyChannelOutcome, NotifyDriverOutcome } from "@silvicom/shared";
import { createSupabaseRecorder } from "../testing/supabaseRecorder.js";
import { testEnv } from "../testing/testEnv.js";

/**
 * The `messaging.notify_driver` executor (lane M, D-ORC65, D-ORC110). The channels' doors are proven in their own
 * files (`notifyDriver.test.ts`, `textDriver.test.ts`, `messageDriver.test.ts`); here, what the executor hands them
 * and what their answer means to the runner.
 */
const messaging = vi.hoisted(() => ({ notify: vi.fn(), precheck: vi.fn() }));
vi.mock("../modules/messaging/index.js", () => ({
  driverLineTexter: () => ({}),
  notifyDriver: messaging.notify,
  notifyDriverPrecheck: messaging.precheck,
}));
const { notifyDriverExecutor, opsExecutionOfNotify, NOTIFY_RETRY_AFTER_ERROR_MS } = await import("./notifyDriverExecutor.js");

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const ACTION = "33333333-3333-4333-8333-333333333333";
const MESSAGE = "55555555-5555-4555-8555-555555555555";
const NOW = new Date("2026-12-03T04:00:00Z"); // 10 pm Central
const request = { driverId: DRIVER, messageId: MESSAGE, templateKey: "idling.first", text: "Truck 765 has idled 40 min while parked." };

const sent: NotifyChannelOutcome = { outcome: "sent", replayed: false, communicationId: "c1" };
const quiet: NotifyChannelOutcome = { outcome: "held", reason: "quiet_hours", communicationId: null };
const dbFail: NotifyChannelOutcome = { outcome: "held", reason: "error_before_send", communicationId: null };
const noApp: NotifyChannelOutcome = { outcome: "refused", reason: "no_live_app", communicationId: null };
const noGrant: NotifyChannelOutcome = { outcome: "refused", reason: "not_agreed", communicationId: null };
const optedOut: NotifyChannelOutcome = { outcome: "refused", reason: "opted_out", communicationId: null };
const unsure: NotifyChannelOutcome = { outcome: "uncertain", communicationId: "c2" };
const of = (app: NotifyChannelOutcome, sms: NotifyChannelOutcome): NotifyDriverOutcome =>
  ({ app, sms, reached: app.outcome === "sent" || sms.outcome === "sent" });
const WINDOW = "2026-12-03T15:00:00.000Z";
const when = { quietHoursEnd: async () => WINDOW, retryAt: "2026-12-03T04:05:00.000Z" };

describe("opsExecutionOfNotify — a notify_driver in the runner's words", () => {
  it("reached on either channel succeeds, with both channels' outcomes", async () => {
    expect(await opsExecutionOfNotify(of(sent, noGrant), when)).toEqual({ kind: "succeeded", result: { app: sent, sms: noGrant, reached: true } });
    expect(await opsExecutionOfNotify(of(noApp, sent), when)).toMatchObject({ kind: "succeeded" });
  });

  it("an opt-out is a recorded hold, never a failure (D-ORC37)", async () => {
    expect(await opsExecutionOfNotify(of(optedOut, optedOut), when)).toEqual({ kind: "held", reason: "opted_out" });
  });

  it("a text out of hours defers to the window at the truck, even when the app posted (together, D-ORC55)", async () => {
    expect(await opsExecutionOfNotify(of(sent, quiet), when)).toEqual({ kind: "deferred", until: WINDOW, reason: "quiet_hours" });
  });

  it("a channel held by our own database error before the provider retries shortly — nothing went", async () => {
    expect(await opsExecutionOfNotify(of(dbFail, noGrant), when)).toEqual({ kind: "deferred", until: when.retryAt, reason: "error_before_send" });
  });

  it("an uncertain channel with nothing reached is unknown — recorded unverified, never resent (D-ORC15)", async () => {
    expect(await opsExecutionOfNotify(of(noApp, unsure), when)).toMatchObject({ kind: "unknown" });
  });

  it("both channels refused fails, naming each reason", async () => {
    expect(await opsExecutionOfNotify(of(noApp, noGrant), when)).toEqual({ kind: "failed", error: "refused: app no_live_app, sms not_agreed" });
  });
});

describe("notifyDriverExecutor", () => {
  const admin = createSupabaseRecorder({ tables: {} }).client;
  const zones = vi.fn(async () => ["America/Chicago"]);
  const ex = notifyDriverExecutor(admin, testEnv({}), { texter: {} as never, carrierName: async () => "Silvicom Inc", zones, now: () => NOW });

  beforeEach(() => {
    messaging.notify.mockReset();
    messaging.precheck.mockReset();
    zones.mockClear();
  });

  it("sends under the playbook's message id with the ops action's id on the ledger rows, as the policy that decided it", async () => {
    messaging.notify.mockResolvedValue(of(sent, sent));
    const r = await ex.execute({ orgId: ORG, actionId: ACTION, idempotencyKey: "k", request, principal: "policy:idling@3", approvedBy: null });
    expect(r.kind).toBe("succeeded");
    const [, , , ctx, input] = messaging.notify.mock.calls[0]!;
    expect(ctx).toEqual({ orgId: ORG, policyRef: "policy:idling@3", carrier: "Silvicom Inc", now: NOW });
    expect(input).toEqual({ ...request, actionId: ACTION });
  });

  it("defers a held text to the next quiet-hours opening at the truck's own zones (D-ORC74)", async () => {
    messaging.notify.mockResolvedValue(of(noApp, quiet));
    const r = await ex.execute({ orgId: ORG, actionId: ACTION, idempotencyKey: "k", request });
    expect(r).toEqual({ kind: "deferred", until: "2026-12-03T15:00:00.000Z", reason: "quiet_hours" }); // 9 am Central
    expect(zones).toHaveBeenCalledWith(admin, ORG, DRIVER, NOW);
    expect(NOTIFY_RETRY_AFTER_ERROR_MS).toBe(300_000);
  });

  it("precheck asks the channels' doors and never sends, and says where the text would have gone (D-ORC110, D-ORC118)", async () => {
    const answer = { wouldStop: "not_agreed", target: { driverId: "d-1", driverName: "Dana Diaz", to: "+13125550100", hosVehicle: "T-12" } };
    messaging.precheck.mockResolvedValue(answer);
    expect(await ex.precheck!({ orgId: ORG, actionId: "shadow", idempotencyKey: "k", request })).toEqual(answer);
    expect(messaging.notify).not.toHaveBeenCalled();
    expect(messaging.precheck.mock.calls[0]![3]).toEqual({ orgId: ORG, carrier: "Silvicom Inc", now: NOW });
  });
});
