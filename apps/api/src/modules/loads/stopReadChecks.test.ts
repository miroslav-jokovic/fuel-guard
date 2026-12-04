import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";

/**
 * W7c: the driver's stop screen hears what the placard job decided about the same paper. What would go wrong: an
 * older read's verdict shown after a late page arrived, a trailer photo judged as a document, or the office's reasons
 * shown to the driver.
 */
const reader = vi.hoisted(() => ({ latestReadOfDriverScan: vi.fn(), getRead: vi.fn(), driverScanOfRead: vi.fn() }));
vi.mock("../document-reading/index.js", () => reader);
const ctx = vi.hoisted(() => ({ stopReadContext: vi.fn() }));
vi.mock("./stopReadContext.js", () => ctx);
const verdict = vi.hoisted(() => ({ next: { kind: "accepted" } as unknown }));
vi.mock("@silvicom/shared", async (orig) => ({ ...(await orig<object>()), stopReadVerdict: () => verdict.next, bolTieOut: () => ({ tieOut: "agrees" }) }));
const { stopReadChecks } = await import("./stopReadChecks.js");

const ORG = "org-1";
const world = () => createSupabaseRecorder({
  tables: { load_stop_photos: [{ id: "p1", slot: "bol" }, { id: "p2", slot: "bol" }, { id: "p3", slot: "trailer" }] },
});
const order = { bolNumber: null, pieces: null, weightLb: null, shipperName: null };

beforeEach(() => {
  vi.clearAllMocks();
  verdict.next = { kind: "accepted" };
  reader.latestReadOfDriverScan.mockResolvedValue("read-1");
  reader.getRead.mockResolvedValue({ status: "done", evidence: [], paperAudit: null });
  reader.driverScanOfRead.mockResolvedValue({ photoIds: ["p1", "p2"], imageCount: 2 });
  ctx.stopReadContext.mockResolvedValue({ slot: "bol", declaredPages: 3, order });
});

describe("stopReadChecks", () => {
  it("judges each document slot once, never a trailer photo, org-scoped", async () => {
    const rec = world();
    expect(await stopReadChecks(rec.client, ORG, "stop-1")).toEqual([{ slot: "bol", state: "accepted" }]);
    expect(reader.latestReadOfDriverScan).toHaveBeenCalledWith(rec.client, ORG, ["p1", "p2"]);
    expectOrgScoped(rec, ORG);
  });

  it("asks for the pages by number the verdict names", async () => {
    verdict.next = { kind: "retake", pages: [3], reason: "fewer_pages_than_declared" };
    expect(await stopReadChecks(world().client, ORG, "stop-1")).toEqual([{ slot: "bol", state: "retake", pages: [3], reason: "fewer_pages_than_declared" }]);
  });

  it("says reading while no read exists, while it runs, and while a late page is not yet in the newest read", async () => {
    reader.latestReadOfDriverScan.mockResolvedValueOnce(null);
    expect((await stopReadChecks(world().client, ORG, "stop-1"))[0]!.state).toBe("reading");
    reader.getRead.mockResolvedValueOnce({ status: "running", evidence: [], paperAudit: null });
    expect((await stopReadChecks(world().client, ORG, "stop-1"))[0]!.state).toBe("reading");
    reader.driverScanOfRead.mockResolvedValueOnce({ photoIds: ["p1"], imageCount: 1 });
    expect((await stopReadChecks(world().client, ORG, "stop-1"))[0]!.state).toBe("reading");
  });

  it("hands a failed read or a person's question to the office, with no reason", async () => {
    verdict.next = { kind: "needs_person", reasons: ["readers_disagree"] };
    expect(await stopReadChecks(world().client, ORG, "stop-1")).toEqual([{ slot: "bol", state: "office_checking" }]);
    reader.getRead.mockResolvedValueOnce({ status: "failed", evidence: [], paperAudit: null });
    expect(await stopReadChecks(world().client, ORG, "stop-1")).toEqual([{ slot: "bol", state: "office_checking" }]);
  });
});
