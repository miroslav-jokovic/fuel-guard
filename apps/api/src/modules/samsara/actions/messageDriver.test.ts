import { beforeEach, describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { __resetSamsaraPacing } from "../lib/samsaraHttp.js";
import { testEnv } from "../../../testing/testEnv.js";
import { messageDriver } from "./messageDriver.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const MSG = "33333333-3333-4333-8333-333333333333";
const KEY = "run:44444444-4444-4444-8444-444444444444:notify:1";
const env = testEnv({
  SAMSARA_API_URL: "https://api.samsara.com", SAMSARA_MAX_RPS: 1000, SAMSARA_LIVE_RPS_FRACTION: 1,
  SAMSARA_MAX_RETRIES: 4, SAMSARA_REQUEST_TIMEOUT_MS: 0, SAMSARA_MESSAGE_SEND_ENABLED: true,
});
const ctx = { orgId: ORG, idempotencyKey: KEY, authorKind: "policy" as const, authorRef: "policy:idling" };
const input = { driverId: DRIVER, text: "Truck 765 idling 20 min — please shut down if parked." };

beforeEach(() => __resetSamsaraPacing());

function world(o: { samsaraId?: string | null; claim?: string | null; status?: number; throws?: boolean } = {}) {
  const posts: Array<{ url: string; body: unknown }> = [];
  const rec = createSupabaseRecorder({
    tables: { drivers: [{ samsara_driver_id: o.samsaraId === undefined ? "55037182" : o.samsaraId }] },
    rpc: (fn) => (fn === "record_communication" ? MSG : fn === "record_communication_event" ? (o.claim === undefined ? "ev-1" : o.claim) : null),
  });
  const fetchImpl = (async (url: URL | string, init?: RequestInit) => {
    if (o.throws) throw new Error("socket hang up");
    posts.push({ url: String(url), body: JSON.parse(String(init?.body)) });
    return new Response("{}", { status: o.status ?? 200 });
  }) as typeof fetch;
  return { rec, posts, fetchImpl };
}

describe("messageDriver (samsara.message_driver)", () => {
  it("with sending off (the default) refuses before any read, write or POST", async () => {
    const w = world();
    const r = await messageDriver(w.rec.client, testEnv({ ...env, SAMSARA_MESSAGE_SEND_ENABLED: false }), ctx, input, { fetchImpl: w.fetchImpl, token: "t" });
    expect(r).toMatchObject({ outcome: "refused", communicationId: null });
    expect(w.rec.queries).toHaveLength(0);
    expect(w.posts).toHaveLength(0);
  });

  it("records the message, claims the send, then POSTs once with Samsara's numeric driver id", async () => {
    const w = world();
    const r = await messageDriver(w.rec.client, env, ctx, input, { fetchImpl: w.fetchImpl, token: "t" });
    expect(r).toEqual({ outcome: "sent", communicationId: MSG });
    expect(w.posts).toEqual([{ url: "https://api.samsara.com/v1/fleet/messages", body: { driverIds: [55037182], text: input.text } }]);
    const [record, claim] = w.rec.rpcs();
    expect(record!.args).toMatchObject({ p_org: ORG, p_channel: "samsara_app", p_dedup_key: KEY, p_first_event: "queued", p_driver_id: DRIVER });
    expect(claim!.args).toMatchObject({ p_org: ORG, p_kind: "sent", p_event_key: "samsara:post" });
    expectOrgScoped(w.rec, ORG);
  });

  it("a replay finds the claim taken and never POSTs again", async () => {
    const w = world({ claim: null });
    const r = await messageDriver(w.rec.client, env, ctx, input, { fetchImpl: w.fetchImpl, token: "t" });
    expect(r.outcome).toBe("replayed");
    expect(w.posts).toHaveLength(0);
  });

  it("a driver without a Samsara id in this org is refused before any write", async () => {
    const w = world({ samsaraId: null });
    const r = await messageDriver(w.rec.client, env, ctx, input, { fetchImpl: w.fetchImpl, token: "t" });
    expect(r.outcome).toBe("refused");
    expect(w.rec.rpcs()).toHaveLength(0);
    expect(w.posts).toHaveLength(0);
  });

  it("401 (the token lacks Write Messages, Q-ORC3) is refused and recorded failed", async () => {
    const w = world({ status: 401 });
    const r = await messageDriver(w.rec.client, env, ctx, input, { fetchImpl: w.fetchImpl, token: "t" });
    expect(r).toMatchObject({ outcome: "refused", reason: "http_401" });
    expect(w.rec.rpcs().at(-1)!.args).toMatchObject({ p_kind: "failed", p_provider_status: "http_401" });
  });

  it("a 5xx is uncertain, not failed, and is not retried (it may have landed)", async () => {
    const w = world({ status: 503 });
    const r = await messageDriver(w.rec.client, env, ctx, input, { fetchImpl: w.fetchImpl, token: "t" });
    expect(r.outcome).toBe("uncertain");
    expect(w.posts).toHaveLength(1);
    expect(w.rec.rpcs().some((c) => (c.args as { p_kind?: string }).p_kind === "failed")).toBe(false);
  });

  it("a network failure after the claim is uncertain", async () => {
    const w = world({ throws: true });
    expect((await messageDriver(w.rec.client, env, ctx, input, { fetchImpl: w.fetchImpl, token: "t" })).outcome).toBe("uncertain");
  });

  it("text over 2,500 characters is refused before anything", async () => {
    const w = world();
    const r = await messageDriver(w.rec.client, env, ctx, { ...input, text: "x".repeat(2501) }, { fetchImpl: w.fetchImpl, token: "t" });
    expect(r.outcome).toBe("refused");
    expect(w.posts).toHaveLength(0);
  });
});
