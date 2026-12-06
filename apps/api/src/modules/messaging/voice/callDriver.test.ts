import { afterEach, describe, expect, it, vi } from "vitest";
import { VOICE_SHADOW_TO } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import { callDriver, callDriverPrecheck, officeTestCall, type CallRails } from "./callDriver.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const CASE = "33333333-3333-4333-8333-333333333333";
const CALL = "44444444-4444-4444-8444-444444444444";
const COMM = "66666666-6666-4666-8666-666666666666";
const MSG = "77777777-7777-4777-8777-777777777777";
const RUN = "88888888-8888-4888-8888-888888888888";
const OTHER_RUN = "99999999-9999-4999-8999-999999999999";
const NOW = new Date("2026-12-08T18:00:00Z"); // noon Central

const env = testEnv({
  TELNYX_API_KEY: "k", TELNYX_DRIVERS_FROM: "+18775030525", TELNYX_VOICE_APP_ID: "app-1", TELNYX_VOICE_ASSISTANT_ID: "assistant-1",
  TELNYX_VOICE_ASSISTANT_VERSION: "20261204T165756218869", PUBLIC_API_URL: "https://360.example.com",
});
/** A worker's call: the run is the problem (D-ORC119); idling's problem has no desk case yet. */
const input = {
  driverId: DRIVER, callId: CALL, runId: RUN, templateKey: "idling.call",
  facts: { driverFirstName: "Sam", truck: "4411", place: "Love's, Joliet IL", idleMinutes: 40 },
};

function rails(over: Partial<{ off: boolean; duty: "driving" | "not_driving" | "unknown"; speed: number | null; zones: string[] }> = {}): CallRails {
  return {
    switchedOff: async () => over.off ?? false,
    duty: async () => over.duty ?? "not_driving",
    speedMph: async () => (over.speed === undefined ? 0 : over.speed),
    zones: async () => over.zones ?? ["America/Chicago"],
  };
}

const has = (q: RecordedQuery, col: string, val?: unknown) => q.filters().some((f) => f.col === col && (val === undefined || f.val === val || (Array.isArray(f.val) && f.val.includes(val))));

/**
 * A driver with a calls grant at their number, texted by the run with no reply since — unless told otherwise. The
 * ledger answers by the key each query names: a call or a message exists only under the run (or case) it was made for.
 */
function world(o: {
  grant?: "calls" | "texts"; calledOnRun?: string; calledOnCase?: boolean; replied?: boolean; texted?: boolean; textedOnCase?: boolean; claimed?: boolean;
} = {}) {
  const onRun = (q: RecordedQuery, run: string | undefined) => run !== undefined && has(q, "run_id", run);
  const seen = new Set<string>();
  return createSupabaseRecorder({
    tables: {
      drivers: [{ id: DRIVER, phone: "(312) 555-0100" }],
      driver_contact_consents: [{ org_id: ORG, driver_id: DRIVER, phone: "+13125550100", channel: o.grant ?? "calls", state: "granted", method: "verbal", recorded_at: "2026-12-05T15:00:00Z" }],
      driver_message_optouts: [],
      communications: (q) => {
        if (has(q, "dedup_key")) return o.claimed ? [{ id: COMM }] : [];
        if (has(q, "channel", "call")) return onRun(q, o.calledOnRun) || (o.calledOnCase && has(q, "case_id", CASE)) ? [{ id: "old-call", occurred_at: "2026-12-08T17:30:00Z" }] : [];
        if (has(q, "direction", "inbound")) return o.replied ? [{ id: "reply" }] : [];
        const text = [{ id: MSG, occurred_at: "2026-12-08T17:00:00Z" }];
        if (has(q, "run_id", RUN)) return o.texted === false ? [] : text;
        return o.textedOnCase && has(q, "case_id", CASE) ? text : [];
      },
      communication_events: (q) => {
        if (has(q, "event_key", "dial:attempt")) return o.claimed || o.calledOnRun !== undefined || o.calledOnCase ? [{ id: "claim" }] : [];
        return [{ communication_id: MSG, kind: "sent" }];
      },
    },
    rpc: (fn: string, args: unknown) => {
      if (fn === "record_communication") return COMM;
      const a = args as { p_event_key: string };
      if (seen.has(a.p_event_key)) return null;
      seen.add(a.p_event_key);
      return `ev-${seen.size}`;
    },
  });
}

function telnyx(status: number | "throw", body: unknown = { call_sid: "v3:sid-1", status: "queued" }) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    if (status === "throw") throw new Error("socket hang up");
    return new Response(JSON.stringify(body), { status });
  });
}

afterEach(() => vi.restoreAllMocks());

describe("messaging.call_driver (ORC-V1, checklist A, Shadow to the office phone only)", () => {
  it("asks every gate about the real driver, then rings ONLY the office test phone with the problem's facts and the pinned version", async () => {
    const f = telnyx(200);
    const rec = world();
    const r = await callDriver(rec.client, env, { orgId: ORG, policyRef: "policy:idling@3", rails: rails(), now: NOW }, input);
    expect(r).toEqual({ outcome: "dialled", communicationId: COMM, callSid: "v3:sid-1" });
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe("https://api.telnyx.com/v2/texml/ai_calls/app-1");
    const body = JSON.parse(String((init as RequestInit).body));
    expect(body).toMatchObject({
      From: "+18775030525", To: VOICE_SHADOW_TO, AIAssistantId: "assistant-1", AIAssistantVersion: "20261204T165756218869",
      AIAssistantDynamicVariables: { driver_first_name: "Sam", truck: "4411", place: "Love's, Joliet IL", idle_minutes: "40", call_ref: COMM },
      MachineDetection: "Enable", DetectionMode: "PremiumCallScreening", AsyncAmd: true, TimeLimit: 120,
      StatusCallback: `https://360.example.com/api/webhooks/voice/status?ref=${COMM}`,
    });
    expect(body).not.toHaveProperty("Record");
    // The ledger row names the driver it was ABOUT and the number it actually rang.
    const row = rec.rpcs().find((c) => c.fn === "record_communication")!.args as Record<string, unknown>;
    expect(row).toMatchObject({ p_channel: "call", p_driver_id: DRIVER, p_counterpart_address: VOICE_SHADOW_TO, p_run_id: RUN, p_case_id: null, p_dedup_key: `driver_call:${CALL}`, p_first_event: "queued" });
    // Telnyx's id is kept on the row: it is what binds every later callback to this call.
    expect(rec.forTable("communications").find((q) => q.write?.method === "update")?.write?.payload).toEqual({ provider_message_id: "v3:sid-1" });
    expectOrgScoped(rec, ORG);
  });

  it("refuses without a calls grant — a texts-only consent never covers a call (D-ORC72e) — and writes and dials nothing", async () => {
    const f = telnyx(200);
    const rec = world({ grant: "texts" });
    expect(await callDriver(rec.client, env, { orgId: ORG, policyRef: null, rails: rails(), now: NOW }, input)).toEqual({ outcome: "refused", reason: "no_calls_consent", communicationId: null });
    expect(f).not.toHaveBeenCalled();
    expect(rec.rpcs()).toEqual([]);
  });

  it("one call per problem, rung three only, and the kill switch: each refuses before any write", async () => {
    const f = telnyx(200);
    const ctx = (r: CallRails) => ({ orgId: ORG, policyRef: null, rails: r, now: NOW });
    expect(await callDriver(world({ calledOnRun: RUN }).client, env, ctx(rails()), input)).toMatchObject({ reason: "already_called" });
    expect(await callDriver(world({ replied: true }).client, env, ctx(rails()), input)).toMatchObject({ reason: "not_rung_three" });
    expect(await callDriver(world({ texted: false }).client, env, ctx(rails()), input)).toMatchObject({ reason: "not_rung_three" });
    expect(await callDriver(world().client, env, ctx(rails({ off: true })), input)).toMatchObject({ reason: "switched_off" });
    expect(f).not.toHaveBeenCalled();
  });

  it("D-ORC119: the run is the problem — a second call on the same run is refused, another run's call is not, and rung 3 reads messages by run_id", async () => {
    const f = telnyx(200);
    const ctx = { orgId: ORG, policyRef: null, rails: rails(), now: NOW };
    expect(await callDriver(world({ calledOnRun: RUN }).client, env, ctx, input)).toEqual({ outcome: "refused", reason: "already_called", communicationId: null });
    expect(f).not.toHaveBeenCalled();
    // Rung 3 is asked of the ledger by the run's own id; a run that texted nothing is not at rung 3.
    const rec = world({ calledOnRun: OTHER_RUN });
    expect((await callDriver(rec.client, env, ctx, input)).outcome).toBe("dialled");
    const reads = rec.forTable("communications").filter((q) => !q.write && has(q, "direction", "outbound"));
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((q) => has(q, "run_id", RUN) && !q.filters().some((x) => x.col === "case_id"))).toBe(true);
    expect(await callDriver(world().client, env, ctx, { ...input, runId: OTHER_RUN })).toMatchObject({ reason: "not_rung_three" });
  });

  it("D-ORC119: a call made inside a desk case also counts the case — a call or a text on the case answers both checks", async () => {
    const f = telnyx(200);
    const ctx = { orgId: ORG, policyRef: null, rails: rails(), now: NOW };
    const inCase = { ...input, runId: OTHER_RUN, caseId: CASE };
    expect(await callDriver(world({ calledOnCase: true }).client, env, ctx, inCase)).toMatchObject({ reason: "already_called" });
    expect(f).not.toHaveBeenCalled();
    const rec = world({ textedOnCase: true });
    expect((await callDriver(rec.client, env, ctx, inCase)).outcome).toBe("dialled");
    expect(rec.rpcs().find((c) => c.fn === "record_communication")!.args).toMatchObject({ p_run_id: OTHER_RUN, p_case_id: CASE });
  });

  it("holds while the driver is driving, the truck moves or its speed is unknown, and outside 9–8 at the truck", async () => {
    const ctx = (r: CallRails) => ({ orgId: ORG, policyRef: null, rails: r, now: NOW });
    const f = telnyx(200);
    expect(await callDriver(world().client, env, ctx(rails({ duty: "driving" })), input)).toMatchObject({ outcome: "held", reason: "driving" });
    expect(await callDriver(world().client, env, ctx(rails({ speed: 12 })), input)).toMatchObject({ outcome: "held", reason: "moving" });
    expect(await callDriver(world().client, env, ctx(rails({ speed: null })), input)).toMatchObject({ outcome: "held", reason: "speed_unknown" });
    expect(await callDriver(world().client, env, { ...ctx(rails()), now: new Date("2026-12-09T03:00:00Z") }, input)).toMatchObject({ outcome: "held", reason: "quiet_hours" });
    expect(f).not.toHaveBeenCalled();
  });

  it("a replay of a claimed call never dials again; Telnyx's silence is uncertain, never retried", async () => {
    const f = telnyx(200);
    expect(await callDriver(world({ claimed: true }).client, env, { orgId: ORG, policyRef: null, rails: rails(), now: NOW }, input)).toEqual({ outcome: "replayed", communicationId: COMM });
    expect(f).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    telnyx("throw");
    expect(await callDriver(world().client, env, { orgId: ORG, policyRef: null, rails: rails(), now: NOW }, input)).toEqual({ outcome: "uncertain", communicationId: COMM });
  });

  it("without the voice settings nothing dials (not_configured); the precheck asks the same gates and writes nothing", async () => {
    const f = telnyx(200);
    expect(await callDriver(world().client, testEnv(), { orgId: ORG, policyRef: null, rails: rails(), now: NOW }, input)).toMatchObject({ reason: "not_configured" });
    const rec = world({ grant: "texts" });
    expect(await callDriverPrecheck(rec.client, env, { orgId: ORG, policyRef: null, rails: rails(), now: NOW }, input)).toBe("no_calls_consent");
    expect(await callDriverPrecheck(world().client, env, { orgId: ORG, policyRef: null, rails: rails(), now: NOW }, input)).toBeNull();
    expect(rec.writes()).toEqual([]);
    expect(f).not.toHaveBeenCalled();
  });

  it("the office test call names no driver, rings the office phone, and still obeys the kill switch", async () => {
    const f = telnyx(200);
    const rec = world();
    expect(await officeTestCall(rec.client, env, { orgId: ORG, userId: DRIVER, rails: rails({ off: true }), now: NOW })).toMatchObject({ reason: "switched_off" });
    expect(f).not.toHaveBeenCalled();
    const r = await officeTestCall(rec.client, env, { orgId: ORG, userId: DRIVER, rails: rails(), now: NOW });
    expect(r.outcome).toBe("dialled");
    const row = rec.rpcs().find((c) => c.fn === "record_communication")!.args as Record<string, unknown>;
    expect(row).toMatchObject({ p_counterpart_kind: "address", p_driver_id: null, p_counterpart_address: VOICE_SHADOW_TO, p_author_kind: "user" });
  });
});
