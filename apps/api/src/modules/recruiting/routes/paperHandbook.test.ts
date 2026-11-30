import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * The driver handbook signed on paper (ADD-AND-SEND-PLAN.md AS-5, D-AS3): a `handbook` record citing the scan,
 * `detail.source = 'paper'` — the row the checklist's "Handbook signed" step is done on.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const OTHER_DRIVER = "99999999-8888-4999-8aaa-bbbbbbbbbbbb";
const INVITE = "33333333-4444-4555-8666-777777777777";
const DOC = "11111111-2222-4333-8444-555555555555";
const SHA = "a".repeat(64);

const ctx = (role: string): AuthContext => ({ userId: `u-${role}`, email: `${role}@x.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = { recruiter: ctx("recruiter"), dispatcher: ctx("dispatcher") };

let server: Server;
let baseUrl: string;

const call = (path: string, token: string, body: unknown) =>
  fetch(`${baseUrl}/api/recruitment/applicants/${DRIVER}/paper-handbook${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
const message = async (res: Response): Promise<string> =>
  ((await res.json()) as { error?: { message?: string } }).error?.message ?? "";

const UPLOAD = { document_id: DOC, sha256: SHA, bytes: 900, content_type: "application/pdf" };
const FILING = { document_id: DOC, signed_on: "2026-11-28" };
const scan = (over: Record<string, unknown> = {}) => ({
  id: DOC, org_id: ORG, subject_type: "driver", subject_id: DRIVER, kind: "handbook", ...over,
});

/**
 * ⚠ Function fixtures: the recorder applies no filters, so `qualification_records` must tell the "signed on
 * the link?" read (filtered on `detail->>source`) from the replay read (filtered on `document_id`).
 */
const seed = (over: { documents?: unknown[]; onLink?: boolean; replayOf?: string } = {}): SupabaseRecorder =>
  createSupabaseRecorder({
    tables: {
      drivers: [{ id: DRIVER, org_id: ORG }],
      application_invitations: [{ id: INVITE }],
      documents: (q: RecordedQuery) => {
        if (q.write) return [];
        const id = q.filters().find((f) => f.col === "id")?.val;
        return (over.documents ?? [scan()]).filter((d) => (d as { id: string }).id === id);
      },
      qualification_records: (q: RecordedQuery) => {
        if (q.write) return [];
        if (q.filters().some((f) => f.col === "detail->>source")) return over.onLink ? [{ id: "hb-link" }] : [];
        const docId = q.filters().find((f) => f.col === "document_id")?.val;
        return over.replayOf && docId === DOC ? [{ id: over.replayOf }] : [];
      },
      organizations: [{ id: ORG, timezone: "America/Chicago" }],
      audit_logs: [],
    },
    storage: {
      createSignedUploadUrl: (path: string) => ({ data: { signedUrl: `https://storage.test/${path}`, token: "t", path }, error: null }),
    },
  });
const writesTo = (rec: SupabaseRecorder, table: string) => rec.queries.filter((q) => q.table === table && q.write);

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (t: string): Promise<AuthContext> => {
    const found = CTX[t];
    if (!found) throw new Error("bad token");
    return found;
  };
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});
afterAll(async () => closeTestServer(server));

describe("the handbook signed on paper (AS-5, D-AS3)", () => {
  it("registers the scan as a handbook whatever the caller asks, and refuses outside the section", async () => {
    let rec = seed();
    holder.client = rec.client;
    expect((await call("/document", "recruiter", { ...UPLOAD, kind: "drug_test" })).status).toBe(201);
    expect(writesTo(rec, "documents")[0]?.write?.payload).toMatchObject({ kind: "handbook", subject_id: DRIVER, org_id: ORG });
    rec = seed();
    holder.client = rec.client;
    expect((await call("", "dispatcher", FILING)).status).toBe(403);
    expect(rec.queries).toHaveLength(0);
  });

  it("files a paper handbook record citing the scan, dated as written on the paper", async () => {
    const rec = seed();
    holder.client = rec.client;
    expect((await call("", "recruiter", FILING)).status).toBe(201);
    expect(writesTo(rec, "qualification_records")[0]?.write?.payload).toMatchObject({
      kind: "handbook", driver_id: DRIVER, occurred_on: "2026-11-28", document_id: DOC, result: "Signed on paper",
      detail: { source: "paper", hiring_step: "handbook", invitation_id: INVITE, recorded_by: "u-recruiter" },
    });
    const audit = writesTo(rec, "audit_logs")[0]?.write?.payload as { action?: string } | undefined;
    expect(audit?.action).toBe("compliance.paper_handbook_recorded");
    expectOrgScoped(rec, ORG);
  });

  it("a retried POST files no second record", async () => {
    const rec = seed({ replayOf: "hb-1" });
    holder.client = rec.client;
    const res = await call("", "recruiter", FILING);
    expect(((await res.json()) as { recordId: string }).recordId).toBe("hb-1");
    expect(writesTo(rec, "qualification_records")).toHaveLength(0);
  });

  it("refuses with 409 a handbook already signed on the link, before registering anything", async () => {
    const rec = seed({ onLink: true });
    holder.client = rec.client;
    const res = await call("/document", "recruiter", UPLOAD);
    expect(res.status).toBe(409);
    expect(await message(res)).toMatch(/already signed the handbook on their link/);
    expect(writesTo(rec, "documents")).toHaveLength(0);
  });

  it("refuses another driver's scan, a scan registered as something else, and a date after today", async () => {
    holder.client = seed({ documents: [scan({ subject_id: OTHER_DRIVER })] }).client;
    expect(await message(await call("", "recruiter", FILING))).toMatch(/different driver/);
    holder.client = seed({ documents: [scan({ kind: "employment_application" })] }).client;
    expect(await message(await call("", "recruiter", FILING))).toMatch(/not uploaded as a handbook/);
    holder.client = seed().client;
    expect((await call("", "recruiter", { ...FILING, signed_on: "2999-01-01" })).status).toBe(400);
  });
});
