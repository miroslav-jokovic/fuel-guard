import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";

/**
 * "Watched in the office" (ADD-AND-SEND-PLAN.md AS-5, D-AS3): the office records that the applicant watched the
 * orientation videos at the desk, as an attestation row signed by the office user (`recorded_by`, 0671).
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER_ORG = "11111111-2222-4333-8444-555555555555";
const DRIVER = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const OTHERS_DRIVER = "77777777-8888-4999-8aaa-000000000000";
const INV = "44444444-5555-4666-8777-888888888888";
const V1 = "90000000-0000-4000-8000-000000000001";
const V2 = "90000000-0000-4000-8000-000000000002";

const ctx = (role: string): AuthContext => ({ userId: `u-${role}`, email: `${role}@x.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = { recruiter: ctx("recruiter"), dispatcher: ctx("dispatcher") };

let server: Server;
let baseUrl: string;

const post = (driverId: string, token: string, body: unknown) =>
  fetch(`${baseUrl}/api/recruitment/applicants/${driverId}/orientation-videos/watched-in-office`, {
    method: "POST",
    headers: { "content-type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

function seed(over: { invitations?: unknown[]; profileName?: string | null; insertError?: { code: string; message: string } } = {}): SupabaseRecorder {
  return createSupabaseRecorder({
    tables: {
      drivers: postgrestFixture([
        { id: DRIVER, org_id: ORG },
        { id: OTHERS_DRIVER, org_id: OTHER_ORG },
      ]),
      application_invitations: postgrestFixture((over.invitations ?? [
        { id: INV, org_id: ORG, driver_id: DRIVER, email: null, expires_at: "2099-01-01T00:00:00Z", revoked_at: null, handbook_filed_at: null, orientation_videos_sent_at: null, created_at: "2026-11-30T00:00:00Z" },
      ]) as Array<Record<string, unknown>>),
      user_profiles: over.profileName === null ? [] : [{ user_id: "u-recruiter", full_name: over.profileName ?? "Rita Recruiter" }],
      orientation_video_attestations: (q: RecordedQuery) =>
        q.write
          ? over.insertError ? { data: null, error: over.insertError } : [{ attested_at: "2026-11-30T15:00:00Z" }]
          : [],
      audit_logs: [],
    },
  });
}

const inserted = (rec: SupabaseRecorder) =>
  rec.queries.find((q) => q.table === "orientation_video_attestations" && q.write)?.write?.payload as Record<string, unknown> | undefined;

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

describe("videos watched in the office (AS-5, D-AS3)", () => {
  it("files an attestation on the live invitation, signed by the office user and marked as theirs", async () => {
    const rec = seed();
    holder.client = rec.client;
    const res = await post(DRIVER, "recruiter", { videoIds: [V1, V2, V1] });
    expect(res.status).toBe(201);
    expect(inserted(rec)).toMatchObject({
      org_id: ORG, driver_id: DRIVER, invitation_id: INV, video_ids: [V1, V2], signer_name: "Rita Recruiter", recorded_by: "u-recruiter",
    });
    const audit = rec.queries.find((q) => q.table === "audit_logs" && q.write)?.write?.payload as { action?: string } | undefined;
    expect(audit?.action).toBe("recruitment.orientation_videos_recorded_in_office");
    // `user_profiles` is keyed by the member's own user id, which is not a tenant's row: the acting user's name.
    expectOrgScoped(rec, ORG, { exempt: ["user_profiles"] });
  });

  it("names a member without a profile name by their email, never blank", async () => {
    const rec = seed({ profileName: null });
    holder.client = rec.client;
    await post(DRIVER, "recruiter", { videoIds: [V1] });
    expect(inserted(rec)?.signer_name).toBe("recruiter@x.test");
  });

  it("refuses outside the recruitment section, and an empty choice, before writing anything", async () => {
    let rec = seed();
    holder.client = rec.client;
    expect((await post(DRIVER, "dispatcher", { videoIds: [V1] })).status).toBe(403);
    rec = seed();
    holder.client = rec.client;
    expect((await post(DRIVER, "recruiter", { videoIds: [] })).status).toBe(400);
    expect(inserted(rec)).toBeUndefined();
  });

  it("refuses another org's driver, and an applicant nobody added", async () => {
    holder.client = seed().client;
    expect((await post(OTHERS_DRIVER, "recruiter", { videoIds: [V1] })).status).toBe(404);
    const rec = seed({ invitations: [] });
    holder.client = rec.client;
    const res = await post(DRIVER, "recruiter", { videoIds: [V1] });
    expect(res.status).toBe(409);
    expect(inserted(rec)).toBeUndefined();
  });

  it("says the list changed when the trigger refuses a video that is no longer live (OV024)", async () => {
    holder.client = seed({ insertError: { code: "OV024", message: "not a live video" } }).client;
    const res = await post(DRIVER, "recruiter", { videoIds: [V1] });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("list_changed");
  });
});
