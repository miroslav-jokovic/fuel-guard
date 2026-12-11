import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { BROKER_MAIL_ALL_PERMISSION, brokerMailAdminSchema, brokerMailListSchema, brokerMailWeekSchema, type UserRole } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../testing/httpServer.js";

/**
 * `/api/broker-mail` (BROKER-MAIL-READER-PLAN P2) through the shipped gates: only `requireAuth` is
 * replaced. The promise under test is Q-BM9's — a dispatcher is sent the broker mail of THEIR OWN
 * mailbox and nobody else's, and only the admin (or a role an admin switched `dispatch.broker_mail_all`
 * on for) is sent everyone's — plus the page starting off for every role until the admin turns it on.
 */
const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000031";
const OTHER = "00000000-0000-4000-8000-000000000032";
const LOAD = "00000000-0000-4000-8000-0000000000c1";

let rec: SupabaseRecorder;
let surfaceGrants: Record<string, Record<string, boolean>> = {};
let permissionRows: Array<{ role: string; permission: string; allowed: boolean }> = [];
let rpcError: { code: string; message: string } | null = null;
let settingsRows: Record<string, unknown>[] = [];
let listRows: Array<{ mailbox: string; purposes: string[]; owner_user_id: string | null }> = [];
const audit = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));
vi.mock("../../lib/audit.js", () => ({ writeAudit: audit }));
vi.mock("./gatewayHealth.js", () => ({ getGatewayHealth: async () => ({ state: "ok", commit: "abc1234", lastCycleAt: "2026-11-25T15:00:00Z" }) }));
vi.mock("../../middleware/auth.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../middleware/auth.js")>();
  return {
    ...real,
    requireAuth: (req: Request, _res: Response, next: NextFunction) => {
      req.auth = { userId: USER, orgId: ORG, role: req.header("x-role") as UserRole, email: "t@example.test", sections: null } as never;
      next();
    },
  };
});
// The module check reads the org's purchased modules; dispatch is bought.
vi.mock("../../middleware/requireModule.js", () => ({
  requireModule: () => Object.assign((_q: Request, _s: Response, next: NextFunction) => next(), { gateKind: "module" }),
}));

const { brokerMailRouter } = await import("./routes.js");

const ROSTER = [
  { user_id: USER, mcleod_logins: ["IVOK"], email: "ivo@silvicominc.com", reason: null },
  { user_id: OTHER, mcleod_logins: ["ASEN"], email: "asen@silvicominc.com", reason: null },
  { user_id: null, mcleod_logins: ["ANETA"], email: null, reason: "not_linked" },
];

let approvedMailboxes: string[] | null = null;
let dropAnswer = true;

beforeEach(() => {
  approvedMailboxes = null;
  dropAnswer = true;
  surfaceGrants = {};
  permissionRows = [];
  rpcError = null;
  settingsRows = [];
  listRows = [{ mailbox: "bills@silvicominc.com", purposes: ["repair_bills"], owner_user_id: null }, { mailbox: "ivo@silvicominc.com", purposes: ["repair_bills"], owner_user_id: null }];
  audit.mockClear();
  rec = createSupabaseRecorder({
    tables: {
      org_role_surface_access: (q) => {
        const role = q.filters().find((f) => f.col === "role")?.val as string;
        return Object.entries(surfaceGrants[role] ?? {}).map(([surface_key, allowed]) => ({ role, surface_key, allowed }));
      },
      user_surface_access: [],
      org_role_permissions: () => permissionRows,
      broker_mail_messages: [{
        id: "00000000-0000-4000-8000-0000000000d1", owner_user_id: USER, received_at: "2026-11-25T14:40:00Z",
        from_address: "anna@chrobinson.com", from_domain: "chrobinson.com", subject: "RE: 48213 ETA?", match_state: "one",
        matched_refs: ["48213"], load_id: LOAD, thread_state: "waiting", answered_at: null, addressed_directly: true, org_id: ORG, message_kind: "load",
      }],
      loads: [{ id: LOAD, ref: "48213", org_id: ORG, dispatcher_external_id: "IVOK" }],
      organizations: [{ id: ORG, operating_hours: { tz: "America/Chicago" } }],
      notification_channel_settings: [],
      tms_dispatchers: [{ org_id: ORG, provider: "mcleod", external_id: "IVOK", display_name: "Ivo", is_system: false, is_active: true, user_id: USER }],
      tms_fleets: [],
      mail_gateway_cycles: [{ id: "00000000-0000-4000-8000-0000000000e1", org_id: ORG, started_at: "2026-11-25T14:41:00Z", counts: { messages_in: 3, bodies_read: 0, graph_throttled: 0, errors: 0 } }],
      broker_mail_settings: () => settingsRows,
      broker_mail_backups: [{ org_id: ORG, dispatcher_user_id: USER, backup_user_id: OTHER }],
      notification_contacts: [{ org_id: ORG, user_id: USER, verified_at: "2026-11-01T00:00:00Z", stopped_at: null }],
      mail_gateway_config: () => [{ org_id: ORG, enabled: true, body_reading: false, mail_domains: ["silvicominc.com"], canary_result: "refused", canary_checked_at: null, disabled_reason: null, approved_mailboxes: approvedMailboxes, secret_sign_in_until: "2027-01-15T18:00:00+00:00" }],
      mail_gateway_mailboxes: [
        { org_id: ORG, mailbox: "ivo@silvicominc.com", owner_user_id: USER, state: "connected", last_read_at: "2026-11-25T15:00:00Z", unlinked_at: null, last_probe_at: null },
        { org_id: ORG, mailbox: "bills@silvicominc.com", owner_user_id: null, state: "not_connected", last_read_at: null, unlinked_at: null, last_probe_at: null },
      ],
      mail_gateway_list: (q) => {
        const mb = q.filters().find((f) => f.col === "mailbox")?.val;
        return listRows.filter((r) => mb === undefined || r.mailbox === mb);
      },
    },
    rpc: (fn: string) => {
      if (fn === "mailgw_mailbox_roster") return ROSTER;
      if (fn === "org_member_directory") return [{ user_id: USER, full_name: "Ivo", email: "ivo@silvicominc.com", role: "dispatcher" }, { user_id: OTHER, full_name: "Asen", email: "asen@silvicominc.com", role: "dispatcher" }];
      if (fn === "broker_mail_set_left_out") return rpcError ? { error: rpcError } : [OTHER];
      if (fn === "mailgw_mailbox_list") return [
        { mailbox: "bills@silvicominc.com", owner_user_id: null, purposes: ["repair_bills"], derived: false },
        { mailbox: "ivo@silvicominc.com", owner_user_id: USER, purposes: ["broker_mail", "repair_bills"], derived: true },
      ];
      if (fn === "mail_gateway_set_mailbox") return rpcError ? { error: rpcError } : null;
      if (fn === "mail_gateway_drop_addition") return rpcError ? { error: rpcError } : dropAnswer;
      return null;
    },
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads the JSON answer by field; the schemas are asserted separately
async function call(role: UserRole, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  const app = express();
  app.use(express.json());
  app.use("/api/broker-mail", brokerMailRouter());
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, headers: { "content-type": "application/json", "x-role": role }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  } finally {
    await closeTestServer(server);
  }
}

const messageQueries = () => rec.forTable("broker_mail_messages");
const ownerFilter = (q: { filters(): Array<{ col: string; val: unknown }> }) => q.filters().find((f) => f.col === "owner_user_id")?.val;

describe("GET /api/broker-mail/messages — whose broker mail", () => {
  it("starts off for a dispatcher: the screen is the admin's until it is turned on for the role", async () => {
    expect((await call("dispatcher", "GET", "/api/broker-mail/messages")).status).toBe(403);
    expect(messageQueries()).toHaveLength(0);
  });

  it("once turned on, a dispatcher is sent only their own mailbox's rows — every query filters org AND owner", async () => {
    surfaceGrants = { dispatcher: { "dispatch.broker-mail": true } };
    const r = await call("dispatcher", "GET", "/api/broker-mail/messages?tab=waiting");
    expect(r.status).toBe(200);
    expect(brokerMailListSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.seesAll).toBe(false);
    expect(r.json.dispatchers).toEqual([]);
    expect(r.json.rows[0].load).toEqual({ id: LOAD, ref: "48213" });
    expect(r.json.rows[0].ownerName).toBeNull();
    expect(r.json.myMailbox).toEqual({ read: true, reason: null });
    // P3: the caller sees their own backups read-only (Q-BM10), and whether they can be texted.
    expect(r.json.texts).toEqual({ on: false, me: "ready", myBackups: ["Asen"] });
    expect(messageQueries().length).toBe(4); // the queue's rows and the three counts
    for (const q of messageQueries()) expect(ownerFilter(q)).toBe(USER);
    expectOrgScoped(rec, ORG, { exempt: ["org_role_surface_access", "user_surface_access"] });
  });

  it("keeps Samsara alerts, offers and auto-replies out of both open queues (BMW-2)", async () => {
    surfaceGrants = { dispatcher: { "dispatch.broker-mail": true } };
    await call("dispatcher", "GET", "/api/broker-mail/messages?tab=waiting");
    const open = messageQueries().filter((q) => q.filters().some((f) => f.col === "thread_state" && f.val === "waiting" && q.filters().some((g) => g.col === "match_state")));
    expect(open.length).toBe(3); // the waiting rows, the waiting count, the needs-load count
    for (const q of open) expect(q.filters().find((f) => f.col === "message_kind")?.val).toEqual(["load", "other"]);
  });

  it("refuses a dispatcher asking for a colleague's rows instead of answering with their own", async () => {
    surfaceGrants = { dispatcher: { "dispatch.broker-mail": true } };
    const r = await call("dispatcher", "GET", `/api/broker-mail/messages?owner=${OTHER}`);
    expect(r.status).toBe(403);
    expect(messageQueries()).toHaveLength(0);
  });

  it("dispatch: manage is NOT 'see everyone' — a dispatcher holds it and still gets only their own", async () => {
    surfaceGrants = { dispatcher: { "dispatch.broker-mail": true } };
    await call("dispatcher", "GET", "/api/broker-mail/messages");
    for (const q of messageQueries()) expect(ownerFilter(q)).toBe(USER);
  });

  it("the admin is sent everyone's rows, named, and may narrow to one dispatcher", async () => {
    const all = await call("admin", "GET", "/api/broker-mail/messages");
    expect(all.json.seesAll).toBe(true);
    expect(all.json.rows[0].ownerName).toBe("Ivo");
    expect(all.json.dispatchers.map((d: { name: string }) => d.name)).toEqual(["Asen", "Ivo"]);
    for (const q of messageQueries()) expect(ownerFilter(q)).toBeUndefined();
    rec.queries.length = 0;
    expect((await call("admin", "GET", `/api/broker-mail/messages?owner=${OTHER}`)).status).toBe(200);
    for (const q of messageQueries()) expect(ownerFilter(q)).toBe(OTHER);
  });

  it("a role the admin switched dispatch.broker_mail_all on for sees everyone's", async () => {
    surfaceGrants = { fleet_manager: { "dispatch.broker-mail": true } };
    permissionRows = [{ role: "fleet_manager", permission: BROKER_MAIL_ALL_PERMISSION, allowed: true }];
    const r = await call("fleet_manager", "GET", `/api/broker-mail/messages?owner=${OTHER}`);
    expect(r.status).toBe(200);
    expect(r.json.seesAll).toBe(true);
  });

  it("refuses an unknown queue", async () => {
    expect((await call("admin", "GET", "/api/broker-mail/messages?tab=everything")).status).toBe(400);
  });
});

describe("Settings › Broker mail — the admin's alone (Q-BM9)", () => {
  it("refuses a fleet manager every endpoint, even granted the screen", async () => {
    surfaceGrants = { fleet_manager: { "admin.settings.broker-mail": true } };
    expect((await call("fleet_manager", "GET", "/api/broker-mail/admin")).status).toBe(403);
    expect((await call("fleet_manager", "PUT", "/api/broker-mail/settings", { answerWithinMinutes: 30, textsOn: false, backupAfterMinutes: 5 })).status).toBe(403);
    expect((await call("fleet_manager", "PUT", `/api/broker-mail/mailboxes/${OTHER}/left-out`, { leftOut: true })).status).toBe(403);
    expect((await call("fleet_manager", "PUT", `/api/broker-mail/mailboxes/${USER}/backups`, { backupUserIds: [OTHER] })).status).toBe(403);
    expect(rec.forTable("broker_mail_backups").some((q) => q.write)).toBe(false);
    expect(rec.forTable("broker_mail_settings").some((q) => q.write)).toBe(false);
  });

  it("gives the admin the gateway's state and the roster with Graph's word on each mailbox, org-scoped", async () => {
    const r = await call("admin", "GET", "/api/broker-mail/admin");
    expect(r.status).toBe(200);
    expect(brokerMailAdminSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.gateway).toMatchObject({ state: "ok", configured: true, enabled: true, mailDomains: ["silvicominc.com"] });
    // M#6b: the secret sign-in's end is the day ALL reading stops — the page shows it, from 0741's own column.
    expect(r.json.gateway.readingStopsAt).toBe("2027-01-15T18:00:00+00:00");
    expect(rec.forTable("mail_gateway_config")[0]!.ops.find((o) => o.method === "select")?.args[0]).toContain("secret_sign_in_until");
    expect(r.json.mailboxes.map((m: { name: string | null; reason: string | null; state: string | null }) => [m.name, m.reason, m.state]))
      .toEqual([["Asen", null, null], ["Ivo", null, "connected"], [null, "not_linked", null]]);
    const ivo = r.json.mailboxes.find((m: { name: string | null }) => m.name === "Ivo");
    expect(ivo).toMatchObject({ textState: "ready", backups: [{ userId: OTHER, name: "Asen" }] });
    expect(r.json.mailboxes.find((m: { name: string | null }) => m.name === "Asen").textState).toBe("none");
    expect(r.json.members.map((m: { name: string }) => m.name)).toEqual(["Asen", "Ivo"]);
    expectOrgScoped(rec, ORG, { exempt: ["org_role_surface_access", "user_surface_access"] });
  });

  it("saves the answer-by time with an audit row; refuses one under five minutes", async () => {
    expect((await call("admin", "PUT", "/api/broker-mail/settings", { answerWithinMinutes: 4, textsOn: false, backupAfterMinutes: 5 })).status).toBe(400);
    expect((await call("admin", "PUT", "/api/broker-mail/settings", { answerWithinMinutes: 30, textsOn: false, backupAfterMinutes: 5 })).status).toBe(200);
    expect(rec.forTable("broker_mail_settings").some((q) => q.write)).toBe(true);
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "settings.broker_mail_saved", orgId: ORG }));
    expectOrgScoped(rec, ORG, { exempt: ["org_role_surface_access", "user_surface_access"] });
  });

  it("leaves a dispatcher out through the database function, for the caller's org, audited", async () => {
    const r = await call("admin", "PUT", `/api/broker-mail/mailboxes/${OTHER}/left-out`, { leftOut: true });
    expect(r.status).toBe(200);
    const rpc = rec.queries.find((q) => q.table === "rpc:broker_mail_set_left_out");
    expect(rpc).toBeDefined();
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "settings.broker_mail_left_out", entityId: OTHER }));
  });

  it("answers 404 for a non-member and 409 before the gateway is set up — and writes no audit row", async () => {
    rpcError = { code: "22023", message: "not a member" };
    expect((await call("admin", "PUT", `/api/broker-mail/mailboxes/${OTHER}/left-out`, { leftOut: true })).status).toBe(404);
    rpcError = { code: "P0002", message: "no config" };
    expect((await call("admin", "PUT", `/api/broker-mail/mailboxes/${OTHER}/left-out`, { leftOut: true })).status).toBe(409);
    expect(audit).not.toHaveBeenCalled();
  });

  it("switching texts on stores the moment, keeps it on a later save, and clears it when switched off (0651)", async () => {
    expect((await call("admin", "PUT", "/api/broker-mail/settings", { answerWithinMinutes: 20, textsOn: true, backupAfterMinutes: 5 })).status).toBe(200);
    const first = rec.forTable("broker_mail_settings").filter((q) => q.write).at(-1)!.write!.payload as Record<string, unknown>;
    expect(typeof first.texts_on_since).toBe("string");
    settingsRows = [{ org_id: ORG, answer_within_minutes: 20, backup_after_minutes: 5, texts_on_since: "2026-11-25T10:00:00Z" }];
    await call("admin", "PUT", "/api/broker-mail/settings", { answerWithinMinutes: 25, textsOn: true, backupAfterMinutes: 5 });
    expect((rec.forTable("broker_mail_settings").filter((q) => q.write).at(-1)!.write!.payload as Record<string, unknown>).texts_on_since).toBe("2026-11-25T10:00:00Z");
    await call("admin", "PUT", "/api/broker-mail/settings", { answerWithinMinutes: 25, textsOn: false, backupAfterMinutes: 5 });
    expect((rec.forTable("broker_mail_settings").filter((q) => q.write).at(-1)!.write!.payload as Record<string, unknown>).texts_on_since).toBeNull();
    expect(audit).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ meta: expect.objectContaining({ before: expect.objectContaining({ textsOn: true }) }) }));
  });

  it("the admin chooses a dispatcher's backups: the list is replaced for this org and dispatcher, and audited (Q-BM10)", async () => {
    const r = await call("admin", "PUT", `/api/broker-mail/mailboxes/${USER}/backups`, { backupUserIds: [OTHER, OTHER] });
    expect(r.status).toBe(200);
    expect(r.json.backupUserIds).toEqual([OTHER]);
    const writes = rec.forTable("broker_mail_backups").filter((q) => q.write);
    expect(writes.map((q) => q.write!.method)).toEqual(["delete", "insert"]);
    expect(writes[0]!.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "dispatcher_user_id", val: USER }]));
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "settings.broker_mail_backups_saved", meta: expect.objectContaining({ before: [OTHER], after: [OTHER] }) }));
  });

  it("refuses a backup who is not a current member, and a dispatcher as their own backup", async () => {
    const stranger = "00000000-0000-4000-8000-000000000099";
    expect((await call("admin", "PUT", `/api/broker-mail/mailboxes/${USER}/backups`, { backupUserIds: [stranger] })).status).toBe(400);
    expect((await call("admin", "PUT", `/api/broker-mail/mailboxes/${USER}/backups`, { backupUserIds: [USER] })).status).toBe(400);
    expect(rec.forTable("broker_mail_backups").some((q) => q.write)).toBe(false);
  });
});

describe("GET /api/broker-mail/week — the measure week's report (§8)", () => {
  it("is the admin's alone: a fleet manager granted the screen is still refused", async () => {
    surfaceGrants = { fleet_manager: { "admin.settings.broker-mail": true } };
    expect((await call("fleet_manager", "GET", "/api/broker-mail/week")).status).toBe(403);
  });

  it("reads the range org-scoped, page by page, and answers the contract", async () => {
    const r = await call("admin", "GET", "/api/broker-mail/week?from=2026-11-21");
    expect(r.status).toBe(200);
    const week = brokerMailWeekSchema.parse(r.json);
    expect(week.from).toBe("2026-11-21");
    expect(week.to).toBe("2026-11-27");
    expect(week.days).toHaveLength(7);
    expect(week.total.external).toBe(1);
    expect(week.total.match.one).toBe(1);
    // The load's McLeod dispatcher (IVOK → Ivo) is the mailbox's owner.
    expect(week.total.oneOwnersLoad).toBe(1);
    expect(week.total.oneBySubject).toBe(1);
    const messages = rec.queries.filter((q) => q.table === "broker_mail_messages");
    expect(messages.length).toBeGreaterThan(0);
    expectOrgScoped(rec, ORG, { exempt: ["org_role_surface_access", "user_surface_access"] });
  });

  it("refuses a first day that is not a date, or is in the future", async () => {
    expect((await call("admin", "GET", "/api/broker-mail/week?from=last-week")).status).toBe(400);
    expect((await call("admin", "GET", "/api/broker-mail/week?from=2999-01-01")).status).toBe(400);
  });
});

describe("the email panel's routes (P4) sit behind the page's own gate", () => {
  it("a dispatcher whose role does not have the screen yet is refused the panel and every act", async () => {
    const MSG = "00000000-0000-4000-8000-0000000000d1";
    expect((await call("dispatcher", "GET", `/api/broker-mail/messages/${MSG}`)).status).toBe(403);
    expect((await call("dispatcher", "POST", `/api/broker-mail/messages/${MSG}/compose`, {})).status).toBe(403);
    expect((await call("dispatcher", "POST", `/api/broker-mail/messages/${MSG}/close`, { how: "closed_by_phone" })).status).toBe(403);
  });

  it("an id that is not a record id is a 404, and an unknown close word a 400", async () => {
    expect((await call("admin", "GET", "/api/broker-mail/messages/not-an-id")).status).toBe(404);
    expect((await call("admin", "POST", "/api/broker-mail/messages/00000000-0000-4000-8000-0000000000d1/close", { how: "ignored" })).status).toBe(400);
  });
});

describe("Settings › Mail reading — the admin's added mailboxes (RW-M2, D-RW22)", () => {
  const rpcCalls = (fn: string) => rec.queries.filter((q) => q.table === `rpc:${fn}`);

  it("lists each added mailbox with what the gateway reads it for and Graph's word, org-scoped", async () => {
    const r = await call("admin", "GET", "/api/broker-mail/admin");
    expect(brokerMailAdminSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.added).toEqual([
      { mailbox: "bills@silvicominc.com", purposes: ["repair_bills"], readFor: ["repair_bills"], notApproved: false, ownerUserId: null, ownerName: null, state: "not_connected", lastReadAt: null },
      { mailbox: "ivo@silvicominc.com", purposes: ["repair_bills"], readFor: ["broker_mail", "repair_bills"], notApproved: false, ownerUserId: null, ownerName: null, state: "connected", lastReadAt: "2026-11-25T15:00:00Z" },
    ]);
    expectOrgScoped(rec, ORG, { exempt: ["org_role_surface_access", "user_surface_access"] });
  });

  it("while the owner's approved list is in force (0741), an added mailbox off it says so, not that its owner left", async () => {
    approvedMailboxes = ["ivo@silvicominc.com"];
    const r = await call("admin", "GET", "/api/broker-mail/admin");
    expect(brokerMailAdminSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.added.map((a: { mailbox: string; notApproved: boolean }) => [a.mailbox, a.notApproved])).toEqual([
      ["bills@silvicominc.com", true],
      ["ivo@silvicominc.com", false],
    ]);
    expectOrgScoped(rec, ORG, { exempt: ["org_role_surface_access", "user_surface_access"] });
  });

  it("refuses a fleet manager the writes, even granted the screen", async () => {
    surfaceGrants = { fleet_manager: { "admin.settings.broker-mail": true } };
    expect((await call("fleet_manager", "POST", "/api/broker-mail/list", { mailbox: "tom@silvicominc.com", purposes: ["repair_bills"], ownerUserId: null })).status).toBe(403);
    expect((await call("fleet_manager", "POST", "/api/broker-mail/list/remove", { mailbox: "bills@silvicominc.com" })).status).toBe(403);
    expect(rpcCalls("mail_gateway_set_mailbox").length + rpcCalls("mail_gateway_drop_addition").length).toBe(0);
  });

  it("adds a mailbox through the database's door for the caller's org, audited; broker mail without an owner never reaches it", async () => {
    expect((await call("admin", "POST", "/api/broker-mail/list", { mailbox: "tom@silvicominc.com", purposes: ["broker_mail"], ownerUserId: null })).status).toBe(400);
    expect(rpcCalls("mail_gateway_set_mailbox")).toHaveLength(0);
    const r = await call("admin", "POST", "/api/broker-mail/list", { mailbox: " Tom@Silvicominc.com ", purposes: ["repair_bills"], ownerUserId: null });
    expect(r.status).toBe(200);
    expect(rec.rpcs().find((c) => c.fn === "mail_gateway_set_mailbox")?.args).toEqual({ p_org: ORG, p_actor: USER, p_mailbox: "tom@silvicominc.com", p_purposes: ["repair_bills"], p_owner: null });
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "settings.mail_reading_added", entityId: "tom@silvicominc.com", orgId: ORG }));
    expectOrgScoped(rec, ORG, { exempt: ["org_role_surface_access", "user_surface_access"] });
  });

  it("states the database's refusal and writes no audit row", async () => {
    rpcError = { code: "22023", message: "mail reading: tom@vendor.com is outside our mail domains" };
    const r = await call("admin", "POST", "/api/broker-mail/list", { mailbox: "tom@vendor.com", purposes: ["repair_bills"], ownerUserId: null });
    expect(r.status).toBe(400);
    expect(r.json.message ?? r.json.error?.message ?? JSON.stringify(r.json)).toContain("outside our mail domains");
    rpcError = { code: "P0002", message: "no config" };
    expect((await call("admin", "POST", "/api/broker-mail/list", { mailbox: "tom@silvicominc.com", purposes: ["repair_bills"], ownerUserId: null })).status).toBe(409);
    expect(audit).not.toHaveBeenCalled();
  });

  it("removes an added mailbox with ONE call to 0745's drop door — a dispatcher's own address included, no removed→restored pair", async () => {
    const drops = () => rec.rpcs().filter((c) => c.fn === "mail_gateway_drop_addition").map((c) => c.args);
    expect((await call("admin", "POST", "/api/broker-mail/list/remove", { mailbox: "bills@silvicominc.com" })).status).toBe(200);
    expect(drops()).toEqual([{ p_org: ORG, p_actor: USER, p_mailbox: "bills@silvicominc.com" }]);
    rec.reset();
    expect((await call("admin", "POST", "/api/broker-mail/list/remove", { mailbox: "ivo@silvicominc.com" })).status).toBe(200);
    expect(drops()).toEqual([{ p_org: ORG, p_actor: USER, p_mailbox: "ivo@silvicominc.com" }]);
    expect(rec.rpcs().some((c) => c.fn === "mail_gateway_remove_mailbox" || c.fn === "mailgw_mailbox_roster")).toBe(false);
    expect(audit).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ action: "settings.mail_reading_removed", entityId: "ivo@silvicominc.com" }));
    expectOrgScoped(rec, ORG, { exempt: ["org_role_surface_access", "user_surface_access"] });
  });

  it("a mailbox not on the list, or one another admin dropped first (the door answers false), is 404 with no audit row", async () => {
    expect((await call("admin", "POST", "/api/broker-mail/list/remove", { mailbox: "nobody@silvicominc.com" })).status).toBe(404);
    expect(rpcCalls("mail_gateway_drop_addition")).toHaveLength(0);
    dropAnswer = false;
    expect((await call("admin", "POST", "/api/broker-mail/list/remove", { mailbox: "bills@silvicominc.com" })).status).toBe(404);
    expect(audit).not.toHaveBeenCalled();
    rpcError = { code: "22023", message: "mail reading: x is not a member of this org" };
    expect((await call("admin", "POST", "/api/broker-mail/list/remove", { mailbox: "bills@silvicominc.com" })).status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
  });
});
