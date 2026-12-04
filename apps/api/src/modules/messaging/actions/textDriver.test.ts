import { afterEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import { driverLineTexter } from "../driverLine.js";
import { textDriver } from "./textDriver.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const MESSAGE = "55555555-5555-4555-8555-555555555555";
const COMM = "66666666-6666-4666-8666-666666666666";
const INSIDE = new Date("2026-12-02T18:00:00Z"); // noon Central
const OUTSIDE = new Date("2026-12-03T04:00:00Z"); // 10 pm Central
const input = { driverId: DRIVER, messageId: MESSAGE, text: "Truck 765 has idled 40 min — please shut it down." };
const env = testEnv({ SMS_PROVIDER: "telnyx", TELNYX_API_KEY: "k", TELNYX_DRIVERS_FROM: "+13125559999" });
const texter = driverLineTexter(async () => ["America/Chicago"]);

function world(opts: { stopped?: boolean; agreed?: boolean; prior?: boolean; phone?: string | null } = {}) {
  return createSupabaseRecorder({
    tables: {
      communications: opts.prior ? [{ id: COMM }] : [],
      drivers: [{ id: DRIVER, phone: opts.phone === undefined ? "(312) 555-0100" : opts.phone }],
      driver_text_numbers: opts.agreed === false ? [] : [{ id: "n1", stopped_at: opts.stopped ? "2026-11-30T00:00:00Z" : null }],
    },
    rpc: { record_communication: COMM },
  });
}

function telnyx(status: number | "throw", id = "tx-1") {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    if (status === "throw") throw new Error("socket hang up");
    return new Response(JSON.stringify(status < 300 ? { data: { id } } : { errors: [{ title: "Bad" }] }), { status });
  });
}

const ledgerRows = (rec: ReturnType<typeof world>) =>
  rec.rpcs().filter((c) => c.fn === "record_communication").map((c) => c.args as Record<string, unknown>);

afterEach(() => vi.restoreAllMocks());

describe("messaging.text_driver (D-ORC18 amended: consented SMS second)", () => {
  it("texts an agreed number inside the hours, and the ledger row carries Telnyx's id, the driver and the policy", async () => {
    const f = telnyx(200);
    const rec = world();
    const r = await textDriver(rec.client, env, texter, { orgId: ORG, policyRef: "policy:idling", now: INSIDE }, { ...input, caseId: COMM });
    expect(r).toEqual({ outcome: "sent", communicationId: COMM });
    expect(f).toHaveBeenCalledTimes(1);
    expect(ledgerRows(rec)[0]).toMatchObject({
      p_channel: "sms", p_driver_id: DRIVER, p_counterpart_address: "+13125550100", p_provider_message_id: "tx-1",
      p_dedup_key: `driver_sms:${MESSAGE}`, p_author_kind: "policy", p_author_ref: "policy:idling", p_case_id: COMM, p_first_event: "sent",
    });
    expectOrgScoped(rec, ORG);
  });

  it("a stopped number is never texted, and neither is one never agreed", async () => {
    for (const [opts, reason] of [[{ stopped: true }, "stopped"], [{ agreed: false }, "not_agreed"]] as const) {
      const f = telnyx(200);
      const rec = world(opts);
      expect(await textDriver(rec.client, env, texter, { orgId: ORG, policyRef: null, now: INSIDE }, input))
        .toEqual({ outcome: "refused", reason, communicationId: null });
      expect(f).not.toHaveBeenCalled();
      expect(ledgerRows(rec)).toHaveLength(0);
      vi.restoreAllMocks();
    }
  });

  it("outside the texting hours it is held, not sent and not refused", async () => {
    const f = telnyx(200);
    const rec = world();
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, policyRef: null, now: OUTSIDE }, input))
      .toEqual({ outcome: "held", reason: "quiet_hours", communicationId: null });
    expect(f).not.toHaveBeenCalled();
  });

  it("a key already in the ledger is a replay: Telnyx is not called again", async () => {
    const f = telnyx(200);
    const rec = world({ prior: true });
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, policyRef: null, now: INSIDE }, input))
      .toEqual({ outcome: "replayed", communicationId: COMM });
    expect(f).not.toHaveBeenCalled();
    expectOrgScoped(rec, ORG);
  });

  it("no answer from Telnyx is uncertain, recorded queued — never failed, never re-sent", async () => {
    for (const status of ["throw", 503] as const) {
      telnyx(status);
      const rec = world();
      expect(await textDriver(rec.client, env, texter, { orgId: ORG, policyRef: null, now: INSIDE }, input))
        .toEqual({ outcome: "uncertain", communicationId: COMM });
      expect(ledgerRows(rec)[0]).toMatchObject({ p_first_event: "queued" });
      vi.restoreAllMocks();
    }
  });

  it("Telnyx refusing (4xx) is refused and recorded failed", async () => {
    telnyx(400);
    const rec = world();
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, policyRef: null, now: INSIDE }, input))
      .toEqual({ outcome: "refused", reason: "provider_refused", communicationId: COMM });
    expect(ledgerRows(rec)[0]).toMatchObject({ p_first_event: "failed" });
  });

  it("a driver with no usable phone is refused before any send", async () => {
    const f = telnyx(200);
    const rec = world({ phone: null });
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, policyRef: null, now: INSIDE }, input))
      .toEqual({ outcome: "refused", reason: "no_phone", communicationId: null });
    expect(f).not.toHaveBeenCalled();
  });
});
