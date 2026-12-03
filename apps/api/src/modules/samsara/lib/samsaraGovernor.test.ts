import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testEnv } from "../../../testing/testEnv.js";
import {
  governorOrgKey,
  governorTake,
  samsaraDeferralOf,
  SamsaraDeferredError,
  samsaraEndpointTier,
  SAMSARA_GOVERNOR_SHARE,
  SAMSARA_TIER_RATE,
  withSamsaraDeferral,
} from "./samsaraGovernor.js";
import { __resetSamsaraPacing, samsaraFetch } from "./samsaraHttp.js";

const env = testEnv({ SAMSARA_MAX_RPS: 1000, SAMSARA_MAX_RETRIES: 4, SAMSARA_REQUEST_TIMEOUT_MS: 0 }); // no per-token pacing waits
const STATS = "https://api.samsara.test/fleet/vehicles/stats?types=gps";
const res = (status: number, headers: Record<string, string> = {}) => new Response("{}", { status, headers });

beforeEach(() => __resetSamsaraPacing());
afterEach(() => vi.useRealTimers());

describe("the Samsara read governor (D-ORC16, ORC-M4)", () => {
  it("governs the endpoints the playbooks read, at Level Two; every other endpoint passes straight through", () => {
    expect(samsaraEndpointTier("GET", STATS)).toBe("level_two");
    expect(samsaraEndpointTier("get", new URL("https://api.samsara.test/addresses/"))).toBe("level_two");
    expect(samsaraEndpointTier("GET", "https://api.samsara.test/fleet/vehicles/stats/history")).toBeNull();
    expect(samsaraEndpointTier("GET", "https://api.samsara.test/fleet/hos/clocks")).toBeNull();
    expect(samsaraEndpointTier("POST", STATS)).toBeNull();
  });

  it("paces a tier at half Samsara's rate per organisation, one second of burst; another organisation has its own bucket", () => {
    const a = governorOrgKey("token-a");
    const b = governorOrgKey("token-b");
    expect(SAMSARA_TIER_RATE.level_two * SAMSARA_GOVERNOR_SHARE).toBe(2.5);
    // 2.5 tokens to start: two go at once, the third waits for half a token at 2.5/s (200 ms), the fourth 600 ms.
    const waits = [0, 0, 0, 0].map(() => governorTake(a, "level_two", 0, false));
    expect(waits).toEqual([{ waitMs: 0 }, { waitMs: 0 }, { waitMs: 200 }, { waitMs: 600 }]);
    expect(governorTake(b, "level_two", 0, false)).toEqual({ waitMs: 0 });
    // Ten seconds later the bucket is full again, never fuller than one second's worth.
    const later = [0, 0, 0].map(() => governorTake(a, "level_two", 10_000, false));
    expect(later).toEqual([{ waitMs: 0 }, { waitMs: 0 }, { waitMs: 200 }]);
  });

  it("the organisation key is a digest of the token, never the token", () => {
    expect(governorOrgKey("secret-token")).toMatch(/^[0-9a-f]{16}$/);
    expect(governorOrgKey("secret-token")).not.toContain("secret");
  });

  it("a collector's 429 closes the tier for Retry-After, so the NEXT call waits too, then the collector retries as before", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const starts: number[] = [];
    let calls = 0;
    const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => {
      starts.push(Date.now());
      return ++calls === 1 ? res(429, { "retry-after": "3" }) : res(200);
    });
    const first = samsaraFetch(env, "tok", STATS, { fetchImpl });
    await vi.advanceTimersByTimeAsync(10); // the 429 has come back; the first call is sleeping on Retry-After
    expect(starts).toEqual([0]);
    const second = samsaraFetch(env, "tok", STATS, { fetchImpl }); // another collector, a moment later
    await vi.runAllTimersAsync();
    expect((await first).status).toBe(200);
    expect((await second).status).toBe(200);
    // Neither went back to Samsara before Retry-After had passed: the closed tier held the second caller too.
    expect(starts).toHaveLength(3);
    expect(Math.min(...starts.slice(1))).toBeGreaterThanOrEqual(3000);
  });

  it("a 429 defers, never fails: a playbook's read gets the deferral with Retry-After's time, and Samsara is not asked again", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2026-12-03T15:00:00Z"));
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(res(429, { "retry-after": "20" }));
    const err = await withSamsaraDeferral(() => samsaraFetch(env, "tok", STATS, { fetchImpl })).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(SamsaraDeferredError);
    // A reader that wraps the error keeps the deferral findable through `cause`.
    const wrapped = new Error("live stats failed", { cause: err });
    expect(samsaraDeferralOf(wrapped)).toEqual({ kind: "deferred", until: "2026-12-03T15:00:20.000Z", reason: "samsara_rate_limited", tier: "level_two" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(samsaraDeferralOf(new Error("Samsara API 500"))).toBeNull();

    // While the tier is closed, the next playbook read defers on our own bucket without calling Samsara.
    const again = await withSamsaraDeferral(() => samsaraFetch(env, "tok", STATS, { fetchImpl })).catch((e: unknown) => e);
    expect(samsaraDeferralOf(again)).toMatchObject({ reason: "samsara_governor", until: "2026-12-03T15:00:20.000Z" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("an empty bucket defers a playbook's read until a token is due, and takes nothing from the collectors", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(res(200));
    const key = governorOrgKey("tok");
    governorTake(key, "level_two", 0, false);
    governorTake(key, "level_two", 0, false); // half a token left
    const err = await withSamsaraDeferral(() => samsaraFetch(env, "tok", STATS, { fetchImpl })).catch((e: unknown) => e);
    expect(samsaraDeferralOf(err)).toEqual({ kind: "deferred", until: new Date(200).toISOString(), reason: "samsara_governor", tier: "level_two" });
    expect(fetchImpl).not.toHaveBeenCalled();
    // The deferred read took no token: a collector now waits exactly what it would have waited anyway.
    expect(governorTake(key, "level_two", 0, false)).toEqual({ waitMs: 200 });
  });

  it("outside a playbook's read, and on an ungoverned endpoint, a 429 still retries as it always has", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(res(429, { "retry-after": "1" }))
      .mockResolvedValueOnce(res(200));
    const p = samsaraFetch(env, "tok", "https://api.samsara.test/fleet/hos/clocks", { fetchImpl });
    await vi.runAllTimersAsync();
    expect((await p).status).toBe(200);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});
