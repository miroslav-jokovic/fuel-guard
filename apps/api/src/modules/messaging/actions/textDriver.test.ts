import { afterEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import { driverLineTexter } from "../driverLine.js";
import { textDriver, textDriverPrecheck, textDriverShadow } from "./textDriver.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const MESSAGE = "55555555-5555-4555-8555-555555555555";
const COMM = "66666666-6666-4666-8666-666666666666";
const INSIDE = new Date("2026-12-02T18:00:00Z"); // noon Central
const OUTSIDE = new Date("2026-12-03T04:00:00Z"); // 10 pm Central
const input = { driverId: DRIVER, messageId: MESSAGE, text: "Truck 765 has idled 40 min — please shut it down." };
const env = testEnv({ SMS_PROVIDER: "telnyx", TELNYX_API_KEY: "k", TELNYX_DRIVERS_FROM: "+13125559999" });
const texter = driverLineTexter(async () => ["America/Chicago"]);

/** The driver's own consent record (0713): a standing texts grant for the number, as the verbal button writes it. */
const GRANT = { org_id: ORG, driver_id: DRIVER, phone: "+13125550100", channel: "texts", state: "granted", method: "verbal", recorded_at: "2026-12-01T00:00:00Z" };

function world(opts: { stopped?: boolean; agreed?: boolean; prior?: boolean; phone?: string | null; consents?: Record<string, unknown>[] } = {}) {
  return createSupabaseRecorder({
    tables: {
      communications: opts.prior ? [{ id: COMM }] : [],
      communication_events: opts.prior ? [{ id: "ev-claim" }] : [],
      drivers: [{ id: DRIVER, phone: opts.phone === undefined ? "(312) 555-0100" : opts.phone, full_name: "Dana Diaz", current_hos_vehicle: "T-12" }],
      driver_text_numbers: opts.agreed === false ? [] : [{ id: "n1", stopped_at: opts.stopped ? "2026-11-30T00:00:00Z" : null }],
      driver_contact_consents: opts.consents ?? (opts.agreed === false ? [] : [GRANT]),
    },
    rpc: claimOnce(),
  });
}

/** The ledger's once-per-key event, as 0694's `record_communication_event` keeps it: the first write of a key wins. */
function claimOnce() {
  const seen = new Set<string>();
  return (fn: string, args: unknown) => {
    if (fn === "record_communication") return COMM;
    const a = args as { p_communication: string; p_event_key: string };
    const key = `${a.p_communication}|${a.p_event_key}`;
    if (seen.has(key)) return null;
    seen.add(key);
    return `ev-${seen.size}`;
  };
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
  it("writes the ledger row queued BEFORE texting, then keeps Telnyx's id on it and records it sent (B3)", async () => {
    const f = telnyx(200);
    const rec = world();
    const r = await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: "policy:idling", now: INSIDE }, { ...input, caseId: COMM });
    expect(r).toEqual({ outcome: "sent", communicationId: COMM });
    expect(f).toHaveBeenCalledTimes(1);
    expect(ledgerRows(rec)[0]).toMatchObject({
      p_channel: "sms", p_driver_id: DRIVER, p_counterpart_address: "+13125550100", p_provider_message_id: null,
      p_dedup_key: `driver_sms:${MESSAGE}`, p_author_kind: "policy", p_author_ref: "policy:idling", p_case_id: COMM, p_first_event: "queued",
    });
    const order = rec.queries.map((q) => q.table);
    // The number is read last BEFORE the claim (a claim is never written for a text that then cannot go), and the
    // claim comes before Telnyx: the fetch spy saw one call only after both.
    expect(order.lastIndexOf("driver_text_numbers")).toBeLessThan(order.indexOf("rpc:record_communication"));
    expect(order.indexOf("rpc:record_communication")).toBeLessThan(order.indexOf("rpc:record_communication_event"));
    const idSet = rec.forTable("communications").find((q) => q.write?.method === "update")!;
    expect(idSet.write!.payload).toEqual({ provider_message_id: "tx-1" });
    expect(idSet.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "id", val: COMM }]));
    const events = rec.rpcs().filter((c) => c.fn === "record_communication_event").map((c) => (c.args as { p_event_key: string; p_kind: string }));
    expect(events.map((e) => `${e.p_kind}:${e.p_event_key}`)).toEqual(["queued:send:attempt", "sent:telnyx:accepted"]);
    expectOrgScoped(rec, ORG);
  });

  it("two sends of one message at the same moment text the driver ONCE; the other is a replay (B3)", async () => {
    const f = telnyx(200);
    const rec = world();
    const run = () => textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: "policy:idling", now: INSIDE }, input);
    const results = await Promise.all([run(), run()]);
    expect(f).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.outcome).sort()).toEqual(["replayed", "sent"]);
  });

  it("a STOP that lands after the gates but before the send stops the text (re-read at the last moment)", async () => {
    const f = telnyx(200);
    let reads = 0;
    const rec = createSupabaseRecorder({
      tables: {
        communications: [],
        drivers: [{ id: DRIVER, phone: "(312) 555-0100" }],
        driver_text_numbers: () => [{ id: "n1", stopped_at: ++reads > 1 ? "2026-12-02T17:59:00Z" : null }],
        driver_contact_consents: [GRANT],
      },
      rpc: claimOnce(),
    });
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: INSIDE }, input))
      .toEqual({ outcome: "refused", reason: "stopped", communicationId: null });
    expect(f).not.toHaveBeenCalled();
  });

  it("a stopped number is never texted, and neither is one never agreed", async () => {
    for (const [opts, reason] of [[{ stopped: true }, "stopped"], [{ agreed: false }, "not_agreed"]] as const) {
      const f = telnyx(200);
      const rec = world(opts);
      expect(await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: INSIDE }, input))
        .toEqual({ outcome: "refused", reason, communicationId: null });
      expect(f).not.toHaveBeenCalled();
      expect(ledgerRows(rec)).toHaveLength(0);
      vi.restoreAllMocks();
    }
  });

  it("an agreed number is not enough: the driver's own consent must hold texts for THIS number (audit SHOULD-FIX)", async () => {
    const revokedToOffice = { ...GRANT, state: "revoked", method: "office", recorded_at: "2026-12-02T00:00:00Z" };
    const oldPhone = { ...GRANT, phone: "+13125550199" };
    const formOnly = { ...GRANT, method: "web_form" };
    for (const consents of [[], [GRANT, revokedToOffice], [oldPhone]]) {
      const f = telnyx(200);
      const rec = world({ consents });
      expect(await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: INSIDE }, input))
        .toEqual({ outcome: "refused", reason: "not_agreed", communicationId: null });
      expect(f).not.toHaveBeenCalled();
      expect(ledgerRows(rec)).toHaveLength(0);
      vi.restoreAllMocks();
    }
    // A form grant with no line row (CN1; D-ORC93: 877's filing names the spoken script only) texts nobody either.
    const f = telnyx(200);
    const rec = world({ agreed: false, consents: [formOnly] });
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: INSIDE }, input))
      .toEqual({ outcome: "refused", reason: "not_agreed", communicationId: null });
    expect(f).not.toHaveBeenCalled();
  });

  it("outside the texting hours it is held, not sent and not refused", async () => {
    const f = telnyx(200);
    const rec = world();
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: OUTSIDE }, input))
      .toEqual({ outcome: "held", reason: "quiet_hours", communicationId: null });
    expect(f).not.toHaveBeenCalled();
  });

  it("a key already in the ledger is a replay: Telnyx is not called again", async () => {
    const f = telnyx(200);
    const rec = world({ prior: true });
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: INSIDE }, input))
      .toEqual({ outcome: "replayed", communicationId: COMM });
    expect(f).not.toHaveBeenCalled();
    expectOrgScoped(rec, ORG);
  });

  it("no answer from Telnyx is uncertain, recorded queued — never failed, never re-sent", async () => {
    for (const status of ["throw", 503] as const) {
      telnyx(status);
      const rec = world();
      expect(await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: INSIDE }, input))
        .toEqual({ outcome: "uncertain", communicationId: COMM });
      expect(ledgerRows(rec)[0]).toMatchObject({ p_first_event: "queued" });
      vi.restoreAllMocks();
    }
  });

  it("Telnyx refusing (4xx) is refused and recorded failed", async () => {
    telnyx(400);
    const rec = world();
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: INSIDE }, input))
      .toEqual({ outcome: "refused", reason: "provider_refused", communicationId: COMM });
    expect(ledgerRows(rec)[0]).toMatchObject({ p_first_event: "queued" });
    const events = rec.rpcs().filter((c) => c.fn === "record_communication_event").map((c) => (c.args as { p_kind: string }).p_kind);
    expect(events).toEqual(["queued", "failed"]);
  });

  it("a driver with no usable phone is refused before any send", async () => {
    const f = telnyx(200);
    const rec = world({ phone: null });
    expect(await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: INSIDE }, input))
      .toEqual({ outcome: "refused", reason: "no_phone", communicationId: null });
    expect(f).not.toHaveBeenCalled();
  });

  it("every worker text names the carrier and says how to stop, in code (B6) — and is not sent without a name", async () => {
    const f = telnyx(200);
    const rec = world();
    await textDriver(rec.client, env, texter, { orgId: ORG, carrier: "Silvicom Inc", policyRef: null, now: INSIDE }, { ...input, text: "Truck 765 has idled 40 min." });
    const sent = JSON.parse(String((f.mock.calls[0]![1] as RequestInit).body)) as { text: string };
    expect(sent.text).toBe("Silvicom Inc: Truck 765 has idled 40 min. Reply STOP to end.");
    vi.restoreAllMocks();
    const g = telnyx(200);
    expect(await textDriver(world().client, env, texter, { orgId: ORG, carrier: " ", policyRef: null, now: INSIDE }, input))
      .toEqual({ outcome: "refused", reason: "no_carrier_name", communicationId: null });
    expect(g).not.toHaveBeenCalled();
  });
});

describe("textDriverPrecheck (D-ORC110: Shadow asks the text's doors without sending)", () => {
  const ctx = (now: Date) => ({ orgId: ORG, carrier: "Silvicom Inc", now });
  const writes = (rec: ReturnType<typeof world>) => [...rec.rpcs(), ...rec.queries.filter((q) => q.write)];

  it("answers null for a text that would go, and neither claims a ledger row nor calls Telnyx", async () => {
    const f = telnyx(200);
    const rec = world();
    expect(await textDriverPrecheck(rec.client, env, texter, ctx(INSIDE), input)).toBeNull();
    expect(f).not.toHaveBeenCalled();
    expect(writes(rec)).toEqual([]);
    expectOrgScoped(rec, ORG);
  });

  it("answers what the send would: held out of hours, refused without the driver's grant, refused after STOP", async () => {
    const f = telnyx(200);
    expect(await textDriverPrecheck(world().client, env, texter, ctx(OUTSIDE), input)).toEqual({ outcome: "held", reason: "quiet_hours", communicationId: null });
    expect(await textDriverPrecheck(world({ consents: [] }).client, env, texter, ctx(INSIDE), input)).toMatchObject({ outcome: "refused", reason: "not_agreed" });
    expect(await textDriverPrecheck(world({ stopped: true }).client, env, texter, ctx(INSIDE), input)).toMatchObject({ outcome: "refused", reason: "stopped" });
    expect(f).not.toHaveBeenCalled();
  });
});

describe("textDriverShadow (D-ORC118: where Shadow's text would have gone)", () => {
  const ctx = (now: Date) => ({ orgId: ORG, carrier: "Silvicom Inc", now });

  it("names the driver, the number the line would have texted and their truck, from the read the doors made — sending nothing", async () => {
    const f = telnyx(200);
    const rec = world();
    const r = await textDriverShadow(rec.client, env, texter, ctx(INSIDE), input);
    expect(r).toEqual({ stop: null, target: { driverId: DRIVER, driverName: "Dana Diaz", to: "+13125550100", hosVehicle: "T-12" } });
    expect(f).not.toHaveBeenCalled();
    expect(rec.forTable("drivers")).toHaveLength(1);
    expectOrgScoped(rec, ORG);
  });

  it("still names the driver when the doors stop it — the number is null when there is none to text", async () => {
    expect((await textDriverShadow(world({ consents: [] }).client, env, texter, ctx(INSIDE), input)).target.to).toBe("+13125550100");
    expect(await textDriverShadow(world({ phone: null }).client, env, texter, ctx(INSIDE), input)).toMatchObject({
      stop: { outcome: "refused", reason: "no_phone" }, target: { driverId: DRIVER, driverName: "Dana Diaz", to: null },
    });
  });
});
