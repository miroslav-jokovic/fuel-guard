import { afterEach, describe, expect, it } from "vitest";
import {
  __resetSamsaraGovernor,
  governorPenalize,
  governorReserve,
  samsaraEndpointKey,
  samsaraEndpointTier,
} from "./samsaraGovernor.js";
import { __resetSamsaraPacing, samsaraFetch } from "./samsaraHttp.js";
import { testEnv } from "../../../testing/testEnv.js";

afterEach(() => __resetSamsaraGovernor());

const POST_MESSAGES = samsaraEndpointKey("POST", "https://api.samsara.com/v1/fleet/messages");
const GET_MESSAGES = samsaraEndpointKey("GET", "https://api.samsara.com/v1/fleet/messages?endMs=1&durationMs=2");

describe("endpoint keys and tiers", () => {
  it("drops the query and shapes ids", () => {
    expect(GET_MESSAGES).toBe("GET /v1/fleet/messages");
    expect(samsaraEndpointKey("get", "https://api.samsara.com/fleet/drivers/55037182")).toBe("GET /fleet/drivers/:id");
  });
  it("classifies messages and writes; leaves unclassified reads alone (header: no collector behaviour change)", () => {
    expect(samsaraEndpointTier(POST_MESSAGES)).toBe("level_one");
    expect(samsaraEndpointTier(GET_MESSAGES)).toBe("level_two");
    expect(samsaraEndpointTier("PATCH /fleet/drivers/:id")).toBe("level_one");
    expect(samsaraEndpointTier("GET /fleet/vehicles/stats")).toBeNull();
  });
});

describe("governorReserve (D-ORC16)", () => {
  it("paces POST messages at half of 100/min: one every 1.2 s", () => {
    expect(governorReserve("t", POST_MESSAGES, 0)).toBe(0);
    expect(governorReserve("t", POST_MESSAGES, 0)).toBe(1200);
    expect(governorReserve("t", POST_MESSAGES, 0)).toBe(2400);
  });
  it("paces GET messages at half of 5/s: one every 400 ms", () => {
    governorReserve("t", GET_MESSAGES, 0);
    expect(governorReserve("t", GET_MESSAGES, 0)).toBe(400);
  });
  it("keeps separate buckets per token (per org) and per endpoint", () => {
    governorReserve("a", POST_MESSAGES, 0);
    expect(governorReserve("b", POST_MESSAGES, 0)).toBe(0);
    expect(governorReserve("a", GET_MESSAGES, 0)).toBe(0);
  });
  it("an unclassified endpoint never waits", () => {
    for (let i = 0; i < 5; i++) expect(governorReserve("t", "GET /fleet/vehicles/stats", 0)).toBe(0);
  });
  it("a 429 closes the endpoint for Retry-After, for every later caller", () => {
    governorPenalize("t", POST_MESSAGES, 30_000, 1_000);
    expect(governorReserve("t", POST_MESSAGES, 1_000)).toBe(30_000);
  });
  it("a 429 without Retry-After waits one second (Samsara's sample)", () => {
    governorPenalize("t", GET_MESSAGES, null, 0);
    expect(governorReserve("t", GET_MESSAGES, 0)).toBe(1_000);
  });
});

describe("samsaraFetch honours the governor", () => {
  const env = testEnv({ SAMSARA_MAX_RPS: 1000, SAMSARA_LIVE_RPS_FRACTION: 1, SAMSARA_MAX_RETRIES: 0, SAMSARA_REQUEST_TIMEOUT_MS: 0 });
  it("a 429 on one call makes the next call to that endpoint wait out Retry-After", async () => {
    __resetSamsaraPacing();
    const fetchImpl = (async () => new Response("", { status: 429, headers: { "retry-after": "0.05" } })) as typeof fetch;
    await samsaraFetch(env, "tok", "https://api.samsara.com/v1/fleet/messages", { init: { method: "POST" }, fetchImpl, retry: false });
    expect(governorReserve("tok", POST_MESSAGES)).toBeGreaterThanOrEqual(40);
  });
});
