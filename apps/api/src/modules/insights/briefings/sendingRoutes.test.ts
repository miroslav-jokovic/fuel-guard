import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext, BriefingSending } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";
import { surfaceClaims } from "../../org/surfaceClaimCache.js";

/**
 * `/api/briefing-settings` through the real mount (0727, owner ruling 2026-12-06): each briefing is off
 * until an admin switches it on, the switch is saved as a whole row and audited, and only somebody who
 * manages Settings › Notifications can move it.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MIKI = "90000000-0000-4000-8000-0000000000b0";
const ctx = (userId: string, role: string): AuthContext => ({ userId, email: `${role}@x.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = {
  admin: ctx(MIKI, "admin"),
  fleet_manager: ctx("90000000-0000-4000-8000-0000000000b1", "fleet_manager"),
  dispatcher: ctx("90000000-0000-4000-8000-0000000000b2", "dispatcher"),
  driver: ctx("90000000-0000-4000-8000-0000000000b3", "driver"),
};

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

function seed(switches: Record<string, unknown>[] = []): void {
  rec = createSupabaseRecorder({
    tables: {
      org_role_surface_access: postgrestFixture([]),
      user_surface_access: postgrestFixture([]),
      briefing_settings: postgrestFixture(switches),
      user_profiles: [{ user_id: MIKI, full_name: "Miki Owner" }],
      audit_logs: [],
    },
    rpc: () => true,
  });
  surfaceClaims.forget(() => true);
  holder.client = rec.client;
}
const settings = (token: string, init: RequestInit = {}) =>
  fetch(`${baseUrl}/api/briefing-settings`, { ...init, headers: { "content-type": "application/json", Authorization: `Bearer ${token}` } });
const put = (token: string, body: unknown) => settings(token, { method: "PUT", body: JSON.stringify(body) });
const audits = () => rec.writtenRows("audit_logs") as Record<string, unknown>[];
// `user_profiles` is keyed by the person; the ids it is asked for come from this carrier's own rows.
const EXEMPT = { exempt: ["user_profiles"] };

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (t: string): Promise<AuthContext> => {
    const found = CTX[t];
    if (!found) throw new Error("bad token");
    return found;
  };
  await new Promise<void>((done) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
});
afterAll(async () => closeTestServer(server));

describe("each briefing's on/off switch (/api/briefing-settings, 0727)", () => {
  it("is off for both briefings with no row, and says who switched one on", async () => {
    seed();
    expect(await (await settings("admin")).json()).toEqual({
      daily: { on: false, updatedAt: null, updatedByName: null },
      weekly: { on: false, updatedAt: null, updatedByName: null },
    });
    seed([{ org_id: ORG, kind: "daily", sending_on: true, updated_by: MIKI, updated_at: "2026-12-06T15:00:00Z" }]);
    const body = (await (await settings("admin")).json()) as BriefingSending;
    expect(body.daily).toEqual({ on: true, updatedAt: "2026-12-06T15:00:00Z", updatedByName: "Miki Owner" });
    expect(body.weekly.on).toBe(false);
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("is changed by an admin, one briefing at a time, as a whole row, with the old and the new answer on the Audit page", async () => {
    seed();
    const res = await put("admin", { kind: "weekly", on: true });
    expect(res.status).toBe(200);
    const up = rec.forTable("briefing_settings").find((q) => q.write?.method === "upsert")!;
    expect(up.write!.payload).toMatchObject({ org_id: ORG, kind: "weekly", sending_on: true, updated_by: MIKI });
    expect(Object.keys(up.write!.payload as object).sort()).toEqual(["kind", "org_id", "sending_on", "updated_at", "updated_by"]);
    expect(audits()).toEqual([
      expect.objectContaining({ action: "settings.briefing_sending_saved", org_id: ORG, meta: { kind: "weekly", before: { on: false }, after: { on: true } } }),
    ]);
    expectOrgScoped(rec, ORG, EXEMPT);
  });

  it("refuses everybody who cannot manage Settings, and a body that is not a briefing and a yes or no", async () => {
    for (const who of ["dispatcher", "driver"]) {
      seed();
      expect((await put(who, { kind: "daily", on: true })).status, who).toBe(403);
      expect(rec.forTable("briefing_settings").filter((q) => q.write)).toEqual([]);
    }
    seed();
    expect((await put("admin", { kind: "monthly", on: true })).status).toBe(400);
    expect((await put("admin", { kind: "daily", on: "yes" })).status).toBe(400);
  });
});
