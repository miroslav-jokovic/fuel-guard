import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { testEnv } from "../../testing/testEnv.js";

/**
 * W5 (LOAD-WIZARD-PLAN D-LW1): a driver's own hazmat check is read by the document reader and settled for a person,
 * fail closed on every branch. What would go wrong: pages read out of order or from another record, a failed read
 * leaving the record "Analyzing" for ever, or an untrusted read becoming clearable lines.
 */
const reader = vi.hoisted(() => ({ readDriverPages: vi.fn(), getRead: vi.fn() }));
vi.mock("../document-reading/index.js", () => reader);
const analysis = vi.hoisted(() => ({ startManualAnalysis: vi.fn(() => ({ runId: "run-1" })) }));
vi.mock("./hazmatAnalysis.js", () => analysis);
const records = vi.hoisted(() => ({ attachCaptureRead: vi.fn(async (): Promise<string> => "attached"), transitionLoad: vi.fn(async () => ({ to: "extracting" })) }));
vi.mock("./hazmatLoads.js", () => records);
const decision = vi.hoisted(() => ({ next: { kind: "propose", engineLines: [{ hmtRef: "UN1203" }], equipmentType: "van" } as unknown }));
vi.mock("./stopProposal.js", () => ({ decideStopPlacards: vi.fn(async () => decision.next) }));
const { captureOfRead, runCaptureRead, settleCaptureRead, CAPTURE_NOT_READ_FLAG } = await import("./captureRead.js");

const ORG = "org-1";
const HZ = "hz-1";
const env = testEnv();
const DOCS = [{ id: "doc-1", load_id: HZ, storage_path: "org-1/hz-1/doc-1.webp" }, { id: "doc-2", load_id: HZ, storage_path: "org-1/hz-1/doc-2.webp" }];
const world = (status = "extracting") => createSupabaseRecorder({
  tables: {
    hazmat_loads: [{ driver_id: "drv-1", vehicle_id: "veh-1", trailer_id: null, status }],
    hazmat_documents: (q) => {
      const ids = q.ops.find((o) => o.method === "in")?.args[1] as string[] | undefined;
      return DOCS.filter((d) => !ids || ids.includes(d.id));
    },
  },
  storage: { download: () => ({ data: new Blob(["page"]), error: null }) },
});
const doneRead = { status: "done", result: {}, evidence: [], paperAudit: null };

beforeEach(() => {
  vi.clearAllMocks();
  decision.next = { kind: "propose", engineLines: [{ hmtRef: "UN1203" }], equipmentType: "van" };
});

describe("runCaptureRead", () => {
  it("reads the record's BOL pages in page order as the driver's, org-scoped", async () => {
    reader.readDriverPages.mockResolvedValueOnce({ outcome: "read_requested", assemblyId: "a", readId: "r", pages: 2, reused: false });
    const rec = world();
    await runCaptureRead(rec.client, env, ORG, HZ, "user-drv");
    const [, , , pages] = reader.readDriverPages.mock.calls[0]!;
    expect((pages as { id: string; driverId: string }[]).map((p) => [p.id, p.driverId])).toEqual([["doc-1", "drv-1"], ["doc-2", "drv-1"]]);
    const docs = rec.queries.find((q) => q.table === "hazmat_documents")!;
    expect(docs.ops.filter((o) => o.method === "order").map((o) => o.args[0])).toEqual(["page", "created_at", "id"]);
    expectOrgScoped(rec, ORG);
    expect(analysis.startManualAnalysis).not.toHaveBeenCalled();
  });

  it("holds the record unclearable when no read will come — never leaves it Analyzing", async () => {
    reader.readDriverPages.mockResolvedValueOnce({ outcome: "refused", pageId: "doc-2", refusal: "too_large" });
    await runCaptureRead(world().client, env, ORG, HZ, "user-drv");
    expect(analysis.startManualAnalysis).toHaveBeenCalledWith(expect.anything(), ORG, HZ, env, [CAPTURE_NOT_READ_FLAG]);
  });
});

describe("settleCaptureRead", () => {
  it("gives an accepted read's lines to the record and holds the run for a person", async () => {
    reader.getRead.mockResolvedValueOnce(doneRead);
    expect(await settleCaptureRead(world().client, env, ORG, HZ, "read-1", 2)).toEqual({ outcome: "proposed", hazmatLoadId: HZ, runId: "run-1" });
    expect(records.attachCaptureRead).toHaveBeenCalledWith(expect.anything(), ORG, HZ, "read-1", [{ hmtRef: "UN1203" }]);
    expect(analysis.startManualAnalysis).toHaveBeenCalledWith(expect.anything(), ORG, HZ, env, []);
  });

  it("writes no lines from a read that failed a check, and blocks it from being cleared as it stands", async () => {
    reader.getRead.mockResolvedValueOnce(doneRead);
    decision.next = { kind: "not_proposed", why: { kind: "needs_person", reasons: ["readers_disagree"] } };
    expect((await settleCaptureRead(world().client, env, ORG, HZ, "read-1", 2)).outcome).toBe("needs_person");
    expect(records.attachCaptureRead).toHaveBeenCalledWith(expect.anything(), ORG, HZ, "read-1", null);
    expect(analysis.startManualAnalysis).toHaveBeenCalledWith(expect.anything(), ORG, HZ, env, [CAPTURE_NOT_READ_FLAG]);
  });

  it("settles a failed read too, blocked, with its pages still beside the record", async () => {
    reader.getRead.mockResolvedValueOnce({ ...doneRead, status: "failed" });
    expect((await settleCaptureRead(world().client, env, ORG, HZ, "read-1", 2)).outcome).toBe("needs_person");
    expect(records.attachCaptureRead).toHaveBeenCalledWith(expect.anything(), ORG, HZ, "read-1", null);
  });

  it("blocks a record whose paper already proposed another one", async () => {
    reader.getRead.mockResolvedValueOnce(doneRead);
    records.attachCaptureRead.mockResolvedValueOnce("duplicate");
    expect((await settleCaptureRead(world().client, env, ORG, HZ, "read-1", 2)).outcome).toBe("needs_person");
    expect(analysis.startManualAnalysis).toHaveBeenCalledWith(expect.anything(), ORG, HZ, env, [CAPTURE_NOT_READ_FLAG]);
  });

  it("leaves alone a record a person already moved on, and waits for a read still running", async () => {
    reader.getRead.mockResolvedValueOnce(doneRead);
    records.attachCaptureRead.mockResolvedValueOnce("not_extracting");
    expect((await settleCaptureRead(world().client, env, ORG, HZ, "read-1", 2)).outcome).toBe("not_extracting");
    reader.getRead.mockResolvedValueOnce({ ...doneRead, status: "running" });
    expect((await settleCaptureRead(world().client, env, ORG, HZ, "read-1", 2)).outcome).toBe("read_not_finished");
    expect(analysis.startManualAnalysis).not.toHaveBeenCalled();
  });
});

describe("captureOfRead", () => {
  it("names the record only when every page is one record's", async () => {
    expect(await captureOfRead(world().client, ORG, ["doc-1", "doc-2"])).toBe(HZ);
    expect(await captureOfRead(world().client, ORG, ["doc-1", "photo-9"])).toBeNull();
  });
});
