import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AuthContext, BriefingRecord } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `GET /api/briefings` (ORC-R1): the caller's OWN briefing emails, as sent — never anybody else's, and only
 * behind the Briefings screen.
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MINE = "1b2c3d4e-5f60-4b7c-8d9e-0f1a2b3c4d5e";
const THEIRS = "2c3d4e5f-6071-4c8d-9e0f-1a2b3c4d5e6f";
const env = loadEnv({ NODE_ENV: "test", SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") } as NodeJS.ProcessEnv);

const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const who = (role: string): AuthContext => ({ userId: `u-${role}`, email: `${role}@x.test`, orgId: ORG, role: role as AuthContext["role"] });

const record: BriefingRecord = {
  version: 1,
  kind: "daily",
  period: { from: "2026-12-01", to: "2026-12-01", label: "Tuesday 12/01/2026" },
  // As stored before Q-ORC21 and the 2026-12-04 lists: no `onCallWithoutNumber`, `idleTrucks` or `tires` key at all.
  view: { idle: null, fuelProblems: null, followUps: null, connectors: { needingAttention: 0, feeds: [] } } as unknown as BriefingRecord["view"],
  facts: ["Period: Tuesday 12/01/2026.", "Samsara data feeds: all on time."],
  paragraphs: ["Samsara data feeds: all on time."],
  prose: { source: "template", promptVersion: "v", model: null, inputHash: null, requestId: null, inputTokens: null, outputTokens: null, fallbackReason: "no_key" },
  generatedAt: "2026-12-02T13:05:00Z",
};
const row = (id: string, userId: string) => ({
  id, org_id: ORG, user_id: userId, alert: "ops_briefing_daily", channel: "email", title: "Daily operations briefing",
  items: [{ key: "k", line: "l", briefing: record }], status: "sent", sent_at: "2026-12-02T13:05:02Z", created_at: "2026-12-02T13:05:00Z",
});

let server: Server;
let baseUrl = "";
let rec: SupabaseRecorder;

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const app = createApp(env);
  app.locals.verifyToken = async (token: string): Promise<AuthContext> => who(token);
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});
afterAll(async () => {
  vi.restoreAllMocks();
  await closeTestServer(server);
});

async function ask(role: string, path = "") {
  const rows = [row(MINE, `u-${role}`), row(THEIRS, "u-someone-else")];
  // Answer on the filters the route actually applied, so "only my own" is the QUERY's doing, not the fixture's.
  const deliveries = (q: RecordedQuery) => {
    const eq = new Map(q.filters().map((f) => [f.col, f.val]));
    return rows.filter((r) => (!eq.has("user_id") || r.user_id === eq.get("user_id")) && (!eq.has("id") || r.id === eq.get("id")));
  };
  rec = createSupabaseRecorder({ tables: { notification_deliveries: deliveries } });
  holder.client = rec.client;
  const res = await fetch(`${baseUrl}/api/briefings${path}`, { headers: { Authorization: `Bearer ${role}` } });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe("GET /api/briefings", () => {
  it("lists only the caller's own briefings, org-scoped", async () => {
    const { status, body } = await ask("admin");
    expect(status).toBe(200);
    expect(body.briefings).toEqual([expect.objectContaining({ id: MINE, kind: "daily", periodLabel: "Tuesday 12/01/2026", status: "sent" })]);
    expectOrgScoped(rec, ORG);
    const read = rec.queries.find((q) => q.table === "notification_deliveries")!;
    expect(read.filters()).toEqual(expect.arrayContaining([{ col: "user_id", val: "u-admin" }]));
  });

  it("answers one of the caller's own as it was sent, and somebody else's as missing", async () => {
    const mine = await ask("admin", `/${MINE}`);
    expect(mine.status).toBe(200);
    // A briefing stored before Q-ORC21 reads with no on-call list, never an empty one that says "nobody".
    expect(mine.body.record).toEqual({ ...record, view: { ...record.view, onCallWithoutNumber: null, idleTrucks: null, tires: null, automations: null, shadow: null } });
    expect((await ask("admin", `/${THEIRS}`)).status).toBe(404);
    expect((await ask("admin", "/not-an-id")).status).toBe(404);
  });

  it("is behind the Briefings screen, admin-only since ORC-W0 (D-ORC57): a fleet manager and a dispatcher not", async () => {
    expect((await ask("admin")).status).toBe(200);
    expect((await ask("fleet_manager")).status).toBe(403);
    expect((await ask("dispatcher")).status).toBe(403);
  });
});
