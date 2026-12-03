import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { closeTestServer } from "../../../testing/httpServer.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";

/**
 * W5b (LOAD-WIZARD-PLAN D-LW1): the office's "analyze" on a record with BOL pages goes to the document reader — the
 * one pipeline — never to the retired photo extractor; a record without pages is the manual path, as before.
 */
vi.mock("../../../middleware/auth.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../middleware/auth.js")>()),
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { userId: "u-1", orgId: "org-1", role: "safety_manager", email: "s@example.test" };
    next();
  },
  requireOrg: (_req: Request, _res: Response, next: NextFunction) => next(),
  requireSection: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  requireAnySection: () => (_req: Request, _res: Response, next: NextFunction) => next(),
}));
vi.mock("../../../middleware/requireModule.js", () => ({ requireModule: () => (_req: Request, _res: Response, next: NextFunction) => next() }));
let rec: SupabaseRecorder;
let pages = 0;
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../../lib/audit.js", () => ({ writeAudit: vi.fn(async () => undefined) }));
const queue = vi.hoisted(() => ({ dispatchJob: vi.fn(async () => ({ jobId: "job-1" })) }));
vi.mock("../../../queue/dispatch.js", () => queue);
const capture = vi.hoisted(() => ({ beginCaptureRead: vi.fn(async () => undefined) }));
vi.mock("../captureRead.js", () => capture);
const analysis = vi.hoisted(() => ({ startManualAnalysis: vi.fn(() => ({ runId: "run-1" })) }));
vi.mock("../hazmatAnalysis.js", () => analysis);
const { hazmatRouter } = await import("./index.js");

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req.app.locals as Record<string, unknown>).env = {}; next(); });
  app.use("/api/hazmat", hazmatRouter());
  server = await new Promise<Server>((r) => { const s = app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/hazmat`;
});
afterAll(() => closeTestServer(server));
beforeEach(() => {
  vi.clearAllMocks();
  rec = createSupabaseRecorder({ tables: { hazmat_loads: [{ status: "submitted" }], hazmat_documents: () => ({ data: [], count: pages }) } });
});
const analyze = () => fetch(`${base}/loads/hz-1/analyze`, { method: "POST" });

describe("POST /api/hazmat/loads/:id/analyze (W5b)", () => {
  it("reads a record's BOL pages through the document reader, and starts no run until the read ends", async () => {
    pages = 2;
    const res = await analyze();
    expect(res.status).toBe(202);
    expect(await res.json()).toEqual({ runId: null });
    expect(capture.beginCaptureRead).toHaveBeenCalledWith(rec.client, "org-1", "hz-1");
    expect(queue.dispatchJob).toHaveBeenCalledWith(rec.client, {}, "hazmat_capture_read", expect.objectContaining({
      orgId: "org-1", payload: { hazmatLoadId: "hz-1", requestedBy: "u-1" }, dedupKey: "hazmat_capture_read:hz-1",
    }));
    expect(analysis.startManualAnalysis).not.toHaveBeenCalled();
    expectOrgScoped(rec, "org-1");
  });

  it("runs the manual path for a record without pages", async () => {
    pages = 0;
    expect(await (await analyze()).json()).toEqual({ runId: "run-1" });
    expect(queue.dispatchJob).not.toHaveBeenCalled();
  });
});
