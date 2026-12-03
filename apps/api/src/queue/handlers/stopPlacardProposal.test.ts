import { beforeEach, describe, expect, it, vi } from "vitest";
import { testEnv } from "../../testing/testEnv.js";

/**
 * LOAD-WIZARD-PLAN W6b: the step after a read is done. What this can get wrong that nothing else catches: treating
 * an office upload, a POD or a delivery's paper as a pickup BOL; proposing from a read still in flight; dropping the
 * McLeod tie-out on the way into the verdict; and failing a finished read's job because its proposal was queued twice.
 */
const reader = vi.hoisted(() => ({ driverScanOfRead: vi.fn(), getRead: vi.fn() }));
vi.mock("../../modules/document-reading/index.js", () => reader);
const loads = vi.hoisted(() => ({ stopReadContext: vi.fn() }));
vi.mock("../../modules/loads/index.js", () => loads);
const hazmat = vi.hoisted(() => ({ proposeStopPlacards: vi.fn(), captureOfRead: vi.fn(async (): Promise<string | null> => null), settleCaptureRead: vi.fn() }));
vi.mock("../../modules/hazmat/index.js", () => hazmat);
const queue = vi.hoisted(() => ({ dispatchJob: vi.fn() }));
vi.mock("../dispatch.js", () => queue);

const { JobConflictError } = await import("../../modules/org/index.js");
const { queueStopPlacardProposal, runStopPlacardProposal } = await import("./stopPlacardProposal.js");

const ORG = "org-1";
const READ = "read-1";
const env = testEnv();
const order = { bolNumber: "135071", pieces: 12, weightLb: 22046, shipperName: "ACME" };
const ctx = (over: Record<string, unknown> = {}) => ({
  stopId: "stop-1", slot: "bol", stopKind: "pickup", loadId: "load-1", vehicleId: "veh-1", trailerId: "tr-1",
  driverId: "drv-1", appointmentAt: null, order, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  reader.driverScanOfRead.mockResolvedValue({ photoIds: ["p1", "p2"], imageCount: 2 });
  loads.stopReadContext.mockResolvedValue(ctx());
  reader.getRead.mockResolvedValue({ status: "done", result: {}, evidence: [], paperAudit: null });
  hazmat.proposeStopPlacards.mockResolvedValue({ outcome: "not_proposed", why: { kind: "needs_person", reasons: ["not_read"] } });
  queue.dispatchJob.mockResolvedValue({ jobId: "job-1" });
});

describe("runStopPlacardProposal", () => {
  it("ends at once for a read that is not a driver's stop scan", async () => {
    reader.driverScanOfRead.mockResolvedValue(null);
    expect(await runStopPlacardProposal({} as never, env, ORG, READ)).toEqual({ outcome: "not_a_stop_read", readId: READ });
    expect(loads.stopReadContext).not.toHaveBeenCalled();
    reader.driverScanOfRead.mockResolvedValue({ photoIds: ["p1"], imageCount: 1 });
    loads.stopReadContext.mockResolvedValue(null);
    expect((await runStopPlacardProposal({} as never, env, ORG, READ)).outcome).toBe("not_a_stop_read");
    expect(reader.getRead).not.toHaveBeenCalled();
  });

  it("settles a driver's own hazmat check when the read's pages are that check's, not a stop's (W5)", async () => {
    reader.driverScanOfRead.mockResolvedValue({ photoIds: ["doc-1", "doc-2"], imageCount: 2 });
    loads.stopReadContext.mockResolvedValue(null);
    hazmat.captureOfRead.mockResolvedValueOnce("hz-1");
    hazmat.settleCaptureRead.mockResolvedValueOnce({ outcome: "proposed", hazmatLoadId: "hz-1", runId: "run-1" });
    expect(await runStopPlacardProposal({} as never, env, ORG, READ)).toEqual({
      outcome: "capture", readId: READ, capture: { outcome: "proposed", hazmatLoadId: "hz-1", runId: "run-1" },
    });
    expect(hazmat.settleCaptureRead).toHaveBeenCalledWith({}, env, ORG, "hz-1", READ, 2);
  });

  it("proposes nothing from a POD or a delivery's paper", async () => {
    loads.stopReadContext.mockResolvedValue(ctx({ slot: "pod", stopKind: "dropoff" }));
    expect((await runStopPlacardProposal({} as never, env, ORG, READ)).outcome).toBe("not_a_pickup_bol");
    loads.stopReadContext.mockResolvedValue(ctx({ stopKind: "dropoff" }));
    expect((await runStopPlacardProposal({} as never, env, ORG, READ)).outcome).toBe("not_a_pickup_bol");
    expect(hazmat.proposeStopPlacards).not.toHaveBeenCalled();
  });

  it("waits for a read still in flight, and retries a read it could not fetch", async () => {
    reader.getRead.mockResolvedValue({ status: "reading", result: null, evidence: [], paperAudit: null });
    expect((await runStopPlacardProposal({} as never, env, ORG, READ)).outcome).toBe("read_not_done");
    reader.getRead.mockResolvedValue({ code: "sign_failed", error: "x" });
    await expect(runStopPlacardProposal({} as never, env, ORG, READ)).rejects.toThrow(/sign_failed/);
    expect(hazmat.proposeStopPlacards).not.toHaveBeenCalled();
  });

  it("judges a finished pickup BOL with the McLeod tie-out and hands the verdict and the stop's load to the proposal", async () => {
    const out = await runStopPlacardProposal({} as never, env, ORG, READ);
    expect(out.outcome).toBe("judged");
    if (out.outcome !== "judged") return;
    // An empty read: nothing to tie out, and the verdict says so instead of accepting it.
    expect(out.tieOut.tieOut).toBe("unknown");
    expect(out.verdict).toEqual({ kind: "needs_person", reasons: ["not_read"] });
    expect(hazmat.proposeStopPlacards).toHaveBeenCalledWith(expect.anything(), env, ORG, expect.objectContaining({
      readId: READ, verdict: out.verdict, loadId: "load-1", vehicleId: "veh-1", trailerId: "tr-1", driverId: "drv-1",
    }));
  });
});

describe("queueStopPlacardProposal", () => {
  it("queues one job per read, and a proposal already queued is not the finished read's failure", async () => {
    await queueStopPlacardProposal({} as never, env, ORG, READ);
    expect(queue.dispatchJob).toHaveBeenCalledWith(expect.anything(), env, "stop_placard_proposal", {
      orgId: ORG, payload: { readId: READ }, dedupKey: `stop_placard_proposal:${READ}`,
    });
    queue.dispatchJob.mockRejectedValueOnce(new JobConflictError("stop_placard_proposal"));
    await expect(queueStopPlacardProposal({} as never, env, ORG, READ)).resolves.toBeUndefined();
    queue.dispatchJob.mockRejectedValueOnce(new Error("db down"));
    await expect(queueStopPlacardProposal({} as never, env, ORG, READ)).rejects.toThrow("db down");
  });
});
