import { describe, expect, it } from "vitest";
import { DISPATCH_LANE_LEASE_SECONDS, DISPATCH_LANE_POLL_MS, dispatchLaneOpts } from "./dispatchLane.js";
import { drainKinds } from "./inprocessDrain.js";
import { DISPATCH_JOB_KINDS, isDispatchKind } from "../modules/loads/index.js";
import { SCHEDULER_LANES } from "../schedulerLanes.js";
import { testEnv } from "../testing/testEnv.js";
import type { JobKind } from "../modules/org/index.js";

describe("the dispatch lane's claim loop (DSW-R0, D-DSW73)", () => {
  it("starts no loop while the lane has no kinds — R0 holds the lane before F1b gives it a job", () => {
    expect(dispatchLaneOpts([])).toBeNull();
  });

  it("claims exactly the kinds it is given, every two seconds plus jitter, with a renewable lease", () => {
    const opts = dispatchLaneOpts(["document_read"] as JobKind[]);
    expect(opts).toEqual({
      workerId: "dispatch-lane",
      kinds: ["document_read"],
      leaseSeconds: DISPATCH_LANE_LEASE_SECONDS,
      pollMs: DISPATCH_LANE_POLL_MS,
    });
    // "A claim loop measured in seconds" (D-DSW73), against the general drain's two minutes.
    expect(DISPATCH_LANE_POLL_MS).toBeLessThan(10_000);
  });

  it("copies the kinds list, so the loop cannot change the one list", () => {
    const kinds = ["document_read"] as JobKind[];
    const opts = dispatchLaneOpts(kinds)!;
    opts.kinds!.push("backfill");
    expect(kinds).toEqual(["document_read"]);
  });
});

describe("the dispatch kinds are the lane's alone", () => {
  it("no in-process drain of any other lane claims a dispatch kind", () => {
    const env = testEnv({ EFS_SOAP_ENABLED: true });
    for (const lane of SCHEDULER_LANES) {
      for (const kind of drainKinds(env, lane)) expect(isDispatchKind(kind), `${lane} drains ${kind}`).toBe(false);
    }
  });

  it("isDispatchKind reads the one list", () => {
    for (const kind of DISPATCH_JOB_KINDS) expect(isDispatchKind(kind)).toBe(true);
    expect(isDispatchKind("backfill")).toBe(false);
  });
});
