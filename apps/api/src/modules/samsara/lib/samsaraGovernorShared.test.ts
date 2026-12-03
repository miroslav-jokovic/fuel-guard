import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testEnv } from "../../../testing/testEnv.js";
import {
  __resetSamsaraGovernor,
  governorAcquire,
  governorOrgKey,
  governorPenalizeShared,
  LEASE_BLOCK,
  LEASE_TTL_MS,
  SAMSARA_GOVERNOR_SHARE,
  SAMSARA_TIER_RATE,
  type SamsaraSharedBudget,
} from "./samsaraGovernor.js";

/**
 * Q-ORC20 (OPERATIONS-ORCHESTRATOR-PLAN, ruled (a) 2026-12-03): the governor leases blocks from one shared
 * budget (0708), spends them locally, records a 429 for every process, and falls back to its in-process bucket
 * when the budget cannot answer.
 */
const ORG = governorOrgKey("tok");
const env = testEnv();

beforeEach(() => __resetSamsaraGovernor());
afterEach(() => vi.restoreAllMocks());

/** A budget fake: `grants` answers each lease in turn; every call is remembered. */
function budget(grants: Array<{ granted: number; waitMs: number } | Error>, closedUntil = 0) {
  const leases: Array<{ rate: number; capacity: number; want: number }> = [];
  const penalties: Array<number | null> = [];
  const b: SamsaraSharedBudget = {
    async lease(_o, _t, rate, capacity, want) {
      leases.push({ rate, capacity, want });
      const g = grants.shift() ?? { granted: 0, waitMs: 400 };
      if (g instanceof Error) throw g;
      return g;
    },
    async penalize(_o, _t, retryAfterMs) {
      penalties.push(retryAfterMs);
      return closedUntil;
    },
  };
  return { b, leases, penalties };
}

describe("the shared Samsara read budget (Q-ORC20)", () => {
  it("leases a block, spends it locally, and asks the database again only when the block is gone", async () => {
    const { b, leases } = budget([{ granted: 2, waitMs: 0 }, { granted: 1, waitMs: 0 }]);
    expect(await governorAcquire(b, ORG, "level_two", 0, false)).toEqual({ waitMs: 0, taken: true });
    expect(await governorAcquire(b, ORG, "level_two", 10, false)).toEqual({ waitMs: 0, taken: true });
    expect(leases).toHaveLength(1);
    await governorAcquire(b, ORG, "level_two", 20, false);
    expect(leases).toHaveLength(2);
    // The rate handed to the database is the governor's own — half the tier — never a second copy in SQL.
    expect(leases[0]).toEqual({ rate: SAMSARA_TIER_RATE.level_two * SAMSARA_GOVERNOR_SHARE, capacity: 2.5, want: LEASE_BLOCK });
  });

  it("a leased token not spent within the lease's second is dropped, never spent late", async () => {
    const { b, leases } = budget([{ granted: 2, waitMs: 0 }, { granted: 1, waitMs: 0 }]);
    await governorAcquire(b, ORG, "level_two", 0, false);
    await governorAcquire(b, ORG, "level_two", LEASE_TTL_MS + 1, false);
    expect(leases).toHaveLength(2);
  });

  it("nothing granted: a waiting caller is told to wait and ask again; a playbook's read is deferred", async () => {
    const { b } = budget([{ granted: 0, waitMs: 400 }, { granted: 0, waitMs: 400 }]);
    expect(await governorAcquire(b, ORG, "level_two", 1_000, false)).toEqual({ waitMs: 400, taken: false });
    expect(await governorAcquire(b, ORG, "level_two", 1_000, true)).toEqual({ deferUntil: 1_400 });
  });

  it("a 429 is recorded for every process, drops this process's block, and closes the tier here until the shared close", async () => {
    const { b, leases, penalties } = budget([{ granted: 2, waitMs: 0 }], 9_000);
    await governorAcquire(b, ORG, "level_two", 0, false);
    expect(await governorPenalizeShared(b, ORG, "level_two", 3_000, 100)).toBe(9_000);
    expect(penalties).toEqual([3_000]);
    expect(await governorAcquire(b, ORG, "level_two", 200, true)).toEqual({ deferUntil: 9_000 });
    expect(await governorAcquire(b, ORG, "level_two", 200, false)).toEqual({ waitMs: 8_800, taken: false });
    expect(leases).toHaveLength(1); // the leftover token was dropped, and the closed tier asked nobody
  });

  it("falls back to this process's bucket when the budget errors, and logs it once a minute", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { b } = budget([new Error("db down"), new Error("db down"), new Error("db down"), new Error("db down")]);
    // The in-process bucket's own answers (samsaraGovernor.test.ts): 2.5 tokens, so two now, then 200 ms.
    expect(await governorAcquire(b, ORG, "level_two", 0, false)).toEqual({ waitMs: 0, taken: true });
    expect(await governorAcquire(b, ORG, "level_two", 0, false)).toEqual({ waitMs: 0, taken: true });
    expect(await governorAcquire(b, ORG, "level_two", 0, false)).toEqual({ waitMs: 200, taken: true });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("shared budget unavailable"), expect.objectContaining({ tier: "level_two", error: "db down" }));
    await governorAcquire(b, ORG, "level_two", 61_000, false);
    expect(log).toHaveBeenCalledTimes(2);
  });

  it("a penalty the budget cannot record still closes this process, and a server with no database uses the in-process bucket alone", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const broken: SamsaraSharedBudget = { lease: async () => ({ granted: 5, waitMs: 0 }), penalize: async () => { throw new Error("db down"); } };
    expect(await governorPenalizeShared(broken, ORG, "level_two", 2_000, 0)).toBe(2_000);
    expect(await governorAcquire(broken, ORG, "level_two", 500, true)).toEqual({ deferUntil: 2_000 });
    expect(await governorAcquire(null, governorOrgKey("other"), "level_two", 0, false)).toEqual({ waitMs: 0, taken: true });
  });

  it("the test env configures no database, so every samsaraFetch test runs on the in-process bucket", async () => {
    const { samsaraBudgetFor } = await import("./samsaraBudget.js");
    expect(samsaraBudgetFor(env)).toBeNull();
  });

  it("every 429 is logged with its path and Retry-After, on a governed endpoint or not, and never with the token", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { samsaraFetch } = await import("./samsaraHttp.js");
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 429, headers: { "retry-after": "0" } }));
    const quick = testEnv({ SAMSARA_MAX_RPS: 1000, SAMSARA_MAX_RETRIES: 0, SAMSARA_REQUEST_TIMEOUT_MS: 0 });
    await samsaraFetch(quick, "secret-tok", "https://api.samsara.test/fleet/hos/clocks?x=1", { fetchImpl });
    expect(warn).toHaveBeenCalledWith("[samsara] 429", { path: "/fleet/hos/clocks", tier: null, retryAfterMs: 0, attempt: 0, deferring: false });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-tok");
  });
});
