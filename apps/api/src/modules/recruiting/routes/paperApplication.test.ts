import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import {
  createSupabaseRecorder,
  expectOrgScoped,
  type RecordedQuery,
  type SupabaseRecorder,
} from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * The signed paper application, uploaded in the office (ADD-AND-SEND-PLAN.md AS-5, D-AS4, D-AS6, D-AS14).
 *
 * ⚠ The recruiter is named in the gate test, not looped over: they are `roster: view`, so the compliance
 * door that refuses a typed application would refuse them anyway — this door is the only one they have.
 */

const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const OTHER_DRIVER = "99999999-8888-4999-8aaa-bbbbbbbbbbbb";
const INVITE = "33333333-4444-4555-8666-777777777777";
const DOC = "11111111-2222-4333-8444-555555555555";
const OLD_DOC = "22222222-2222-4333-8444-555555555555";
const SHA = "a".repeat(64);

const ctx = (role: string): AuthContext => ({ userId: `u-${role}`, email: `${role}@x.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = {
  admin: ctx("admin"),
  recruiter: ctx("recruiter"),
  dispatcher: ctx("dispatcher"),
};

let server: Server;
let baseUrl: string;

const call = (path: string, token: string | null, body: unknown) =>
  fetch(`${baseUrl}/api/recruitment/applicants/${DRIVER}/paper-application${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

const message = async (res: Response): Promise<string> =>
  ((await res.json()) as { error?: { message?: string } }).error?.message ?? "";

const UPLOAD = { document_id: DOC, sha256: SHA, bytes: 1200, content_type: "application/pdf" };
const FILING = { document_id: DOC, signed_on: "2026-11-28" };

const invitation = (over: Record<string, unknown> = {}) => ({
  id: INVITE, org_id: ORG, driver_id: DRIVER, submitted_at: null, paper_application_document_id: null, ...over,
});
const scan = (over: Record<string, unknown> = {}) => ({
  id: DOC, org_id: ORG, subject_type: "driver", subject_id: DRIVER, kind: "employment_application", ...over,
});

/**
 * ⚠ Function fixtures, `hiringEvidence.test.ts`' reason: the recorder applies no filters, so a flat array
 * would answer the idempotency lookup for every document id and the replay test would prove nothing.
 */
const seed = (over: {
  invitations?: unknown[];
  documents?: unknown[];
  records?: Array<{ id: string; document_id: string }>;
} = {}): SupabaseRecorder =>
  createSupabaseRecorder({
    tables: {
      drivers: [{ id: DRIVER, org_id: ORG }],
      application_invitations: (q: RecordedQuery) => (q.write ? [] : (over.invitations ?? [invitation()])),
      documents: (q: RecordedQuery) => {
        if (q.write) return [];
        const id = q.filters().find((f) => f.col === "id")?.val;
        return (over.documents ?? [scan()]).filter((d) => (d as { id: string }).id === id);
      },
      qualification_records: (q: RecordedQuery) => {
        if (q.write) return [];
        const docId = q.filters().find((f) => f.col === "document_id")?.val;
        return (over.records ?? []).filter((r) => r.document_id === docId);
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

describe("who may upload a paper application (D-AS4)", () => {
  it("lets a recruiter register the scan and file it", async () => {
    holder.client = seed().client;
    expect((await call("/document", "recruiter", UPLOAD)).status).toBe(201);
    holder.client = seed().client;
    expect((await call("", "recruiter", FILING)).status).toBe(201);
  });

  it("refuses a role outside the recruitment section, and the unauthenticated, before reading anything", async () => {
    const rec = seed();
    holder.client = rec.client;
    expect((await call("", "dispatcher", FILING)).status).toBe(403);
    expect(rec.queries).toHaveLength(0);
    expect((await call("", null, FILING)).status).toBe(401);
  });
});

describe("registering the scan", () => {
  it("files it as the applicant's employment_application, whatever the caller would like", async () => {
    const rec = seed();
    holder.client = rec.client;
    const res = await call("/document", "admin", { ...UPLOAD, kind: "drug_test" });
    expect(res.status).toBe(201);
    const [write] = writesTo(rec, "documents");
    expect(write?.write?.payload).toMatchObject({ kind: "employment_application", subject_type: "driver", subject_id: DRIVER, org_id: ORG });
    expectOrgScoped(rec, ORG);
  });

  it("refuses a file that is neither a PDF nor a photo", async () => {
    holder.client = seed().client;
    expect((await call("/document", "admin", { ...UPLOAD, content_type: "text/plain" })).status).toBe(400);
  });
});

describe("filing it (D-AS6, D-AS14)", () => {
  it("files a paper record citing the scan and points the live invitation at it", async () => {
    const rec = seed();
    holder.client = rec.client;
    const res = await call("", "recruiter", FILING);
    expect(res.status).toBe(201);
    const [record] = writesTo(rec, "qualification_records");
    expect(record?.write?.payload).toMatchObject({
      kind: "employment_application", driver_id: DRIVER, occurred_on: "2026-11-28", document_id: DOC,
      detail: { source: "paper", invitation_id: INVITE, recorded_by: "u-recruiter" },
    });
    const [stamp] = writesTo(rec, "application_invitations");
    expect(stamp?.write?.method).toBe("update");
    expect(stamp?.write?.payload).toMatchObject({ paper_application_document_id: DOC, paper_application_recorded_by: "u-recruiter" });
    expect(stamp?.filters()).toEqual(expect.arrayContaining([{ col: "id", val: INVITE }]));
    const audit = writesTo(rec, "audit_logs")[0]?.write?.payload as { action?: string } | undefined;
    expect(audit?.action).toBe("compliance.paper_application_recorded");
    expectOrgScoped(rec, ORG);
  });

  it("a retried POST files no second record of the same paper", async () => {
    const rec = seed({
      records: [{ id: "rec-1", document_id: DOC }],
      invitations: [invitation({ paper_application_document_id: DOC })],
    });
    holder.client = rec.client;
    const res = await call("", "admin", FILING);
    expect(res.status).toBe(201);
    expect(((await res.json()) as { recordId: string }).recordId).toBe("rec-1");
    expect(writesTo(rec, "qualification_records")).toHaveLength(0);
    expect(writesTo(rec, "application_invitations")).toHaveLength(0);
  });

  it("a better copy moves the invitation's pointer and keeps the earlier scan on file", async () => {
    const rec = seed({ invitations: [invitation({ paper_application_document_id: OLD_DOC })] });
    holder.client = rec.client;
    const res = await call("", "admin", FILING);
    expect(((await res.json()) as { replacedDocumentId: string | null }).replacedDocumentId).toBe(OLD_DOC);
    expect(writesTo(rec, "documents")).toHaveLength(0);
  });

  it("refuses a scan of another driver, or one registered as something else", async () => {
    holder.client = seed({ documents: [scan({ subject_id: OTHER_DRIVER })] }).client;
    expect(await message(await call("", "admin", FILING))).toMatch(/different driver/);
    holder.client = seed({ documents: [scan({ kind: "mvr" })] }).client;
    expect(await message(await call("", "admin", FILING))).toMatch(/not uploaded as an application/);
  });

  it("refuses a signing date after today", async () => {
    const rec = seed();
    holder.client = rec.client;
    const res = await call("", "admin", { ...FILING, signed_on: "2999-01-01" });
    expect(res.status).toBe(400);
    expect(writesTo(rec, "qualification_records")).toHaveLength(0);
  });

  it("refuses with 409 an applicant nobody added, and one whose application was signed on the link", async () => {
    holder.client = seed({ invitations: [] }).client;
    const none = await call("", "admin", FILING);
    expect(none.status).toBe(409);
    expect(await message(none)).toMatch(/Add them as an applicant first/);
    holder.client = seed({ invitations: [invitation({ submitted_at: "2026-11-29T00:00:00Z" })] }).client;
    expect((await call("", "admin", FILING)).status).toBe(409);
  });
});
