import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `/api/me/documents` (DRIVER-APP-ENTERPRISE-PLAN S8g; Q-DA4) through the real `/api/me` mount. The reader's upload
 * and the job queue are mocked (their own suites own them); what this pins is that the photo is read in as THIS
 * driver's scan, lands as one review row scoped to them with their word as the kind, files nothing, and that a resend
 * is the same row.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));
const reader = vi.hoisted(() => ({ registerUpload: vi.fn(), dispatchJob: vi.fn() }));
vi.mock("../../document-reading/index.js", async (real) => ({ ...(await real<object>()), registerUpload: reader.registerUpload }));
vi.mock("../../../queue/dispatch.js", async (real) => ({ ...(await real<object>()), dispatchJob: reader.dispatchJob }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "11111111-2222-4333-8444-555555555555";
const SOURCE = "33333333-4444-4555-8666-777777777777";
const ACTION = "7b0b6f0e-3c8a-4a51-9f1e-2c2f3b0b9a11";
const SHA = "a".repeat(64);

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

function seed(insertError: unknown = null): void {
  rec = createSupabaseRecorder({
    tables: {
      drivers: [{ id: DRIVER, user_id: "u-driver", org_id: ORG }],
      file_intake_items: insertError ? { data: null, error: insertError } : [],
      audit_logs: [],
      documents: [],
      certifications: [],
    },
  });
  holder.client = rec.client;
}
const post = async (path: string, body: unknown) => {
  const res = await fetch(`${baseUrl}/api/me${path}`, {
    method: "POST",
    headers: { Authorization: "Bearer driver", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (): Promise<AuthContext> => ({ userId: "u-driver", email: "d@x.test", orgId: ORG, role: "driver" }) as AuthContext;
  await new Promise<void>((done) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
});
afterAll(async () => closeTestServer(server));

describe("POST /api/me/documents/uploads (S8g)", () => {
  it("asks the reader for a signed upload, naming the file itself", async () => {
    seed();
    reader.registerUpload.mockResolvedValueOnce({ sourceId: SOURCE, uploadUrl: "https://x.test/up", duplicate: false });
    const r = await post("/documents/uploads", { mime: "image/jpeg", byteSize: 1000, sha256: SHA });
    expect([r.status, r.body.sourceId]).toEqual([201, SOURCE]);
    expect(reader.registerUpload.mock.calls.at(-1)![2]).toMatchObject({ sha256: SHA, fileName: "driver-document.jpg" });
  });
});

describe("POST /api/me/documents (S8g)", () => {
  it("reads the photo in as this driver's scan and queues ONE review row scoped to them — filing nothing", async () => {
    seed();
    reader.dispatchJob.mockResolvedValueOnce({ jobId: "j1" });
    const r = await post("/documents", { action_id: ACTION, kind: "medical_card", source_id: SOURCE, sha256: SHA });
    expect([r.status, r.body]).toEqual([201, { status: "sent" }]);
    const [, , kind, opts] = reader.dispatchJob.mock.calls.at(-1)!;
    expect(kind).toBe("document_intake");
    expect(opts.payload).toMatchObject({ sourceId: SOURCE, profile: "compliance_paper", origin: { kind: "driver_scan", ref: ACTION, driverId: DRIVER } });
    expect(rec.writtenRows("file_intake_items")).toEqual([expect.objectContaining({
      id: ACTION, batch_id: ACTION, source_id: SOURCE, page_from: 1, page_to: 1,
      scope_subject_type: "driver", scope_subject_id: DRIVER, proposed_kind: "medical_card", match_basis: "scope",
    })]);
    expect([rec.writtenRows("documents"), rec.writtenRows("certifications")]).toEqual([[], []]);
    expect(JSON.stringify(rec.writtenRows("audit_logs"))).toContain("driver.document_sent");
    expectOrgScoped(rec, ORG);
  });

  it("a resend meets the row it already made: 200, no second audit", async () => {
    seed({ code: "23505", message: "duplicate key" });
    reader.dispatchJob.mockResolvedValueOnce({ conflict: true });
    const r = await post("/documents", { action_id: ACTION, kind: "cdl", source_id: SOURCE, sha256: SHA });
    expect([r.status, r.body]).toEqual([200, { status: "replayed" }]);
    expect(rec.writtenRows("audit_logs")).toEqual([]);
  });

  it("takes only the two papers a driver sends", async () => {
    seed();
    expect((await post("/documents", { action_id: ACTION, kind: "drug_test", source_id: SOURCE, sha256: SHA })).status).toBe(400);
  });
});
