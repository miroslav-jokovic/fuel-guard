import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createHash } from "node:crypto";
import type { AlertConfigurationSummary } from "@silvicom/shared";
import { FIXED_RULES, followUpDetailSchema, followUpListSchema, followUpRulesSchema, followUpTruckCodesSchema, offRouteViewSchema, type UserRole } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";

/**
 * `/api/follow-ups` (WARNING-DESK-PLAN WD4) through the shipped gates — only `requireAuth` and Samsara's
 * two network calls are replaced. The promises under test: one desk per section that owns a category — the
 * shop's maintenance, safety's safety and compliance, dispatch's Route and idling (D-WD13, D-ORC41, D-ORC92) —
 * with the on-call roles also seeing every desk's URGENT cases, read-only (Q-ORC12); reading is not acting (an auditor changes nothing); an action names its actor and
 * the version it saw; a video is fetched only for an event that belongs to the follow-up, and a crash's is
 * never fetched (D-WD7); and only an admin touches the rules (owner ruling 2026-11-26).
 */
const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000031";
const FU_ATIS = "00000000-0000-4000-8000-0000000000f1";
const FU_ROUTE = "00000000-0000-4000-8000-0000000000f2";
const FU_SAFETY = "00000000-0000-4000-8000-0000000000f3";
const FU_STOP = "00000000-0000-4000-8000-0000000000f4";
const TRUCK = "00000000-0000-4000-8000-0000000000b1";
const TRAILER = "00000000-0000-4000-8000-0000000000b2";
const DRIVER = "00000000-0000-4000-8000-0000000000d1";
const SAFE_DRIVER = "00000000-0000-4000-8000-0000000000d2";
const OTHER = "00000000-0000-4000-8000-000000000032";
const DISPATCHER = "00000000-0000-4000-8000-000000000033";
const OUTSIDER = "00000000-0000-4000-8000-000000000034";

let rec: SupabaseRecorder;
let surfaceGrants: Record<string, Record<string, boolean>> = {};
let rpcResult: unknown = null;
const audit = vi.hoisted(() => vi.fn(async () => true));
const samsara = vi.hoisted(() => ({
  configs: vi.fn(async (): Promise<AlertConfigurationSummary[]> => [{ id: "77", name: "Out of route", isEnabled: true, triggerTypeIds: [1027], outOfRouteMeters: 9656 }]),
  video: vi.fn(async () => [{ url: "https://us4-safetymediadelivery.samsara.com/clip.mp4?exp=1", input: "dashcamForwardFacing" }]),
  codes: vi.fn(),
}));

vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));
vi.mock("../../../lib/audit.js", () => ({ writeAudit: audit }));
vi.mock("../../samsara/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../samsara/index.js")>();
  return { ...real, readAlertConfigurations: samsara.configs, fetchSafetyEventVideo: samsara.video, readTruckFaultCodes: samsara.codes };
});
const holders = vi.hoisted(() => ({ fn: vi.fn(async (_a: unknown, _o: string, _s: string): Promise<string[]> => []) }));
vi.mock("../../org/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../org/index.js")>();
  return { ...real, surfaceHolders: holders.fn };
});
const offRoute = vi.hoisted(() => ({ view: vi.fn() }));
vi.mock("../../livemap/index.js", () => ({ readOffRouteViewCached: offRoute.view }));
vi.mock("../../../middleware/auth.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../../middleware/auth.js")>();
  return {
    ...real,
    requireAuth: (req: Request, _res: Response, next: NextFunction) => {
      req.auth = { userId: USER, orgId: ORG, role: req.header("x-role") as UserRole, email: "t@example.test", sections: null } as never;
      next();
    },
  };
});

const { followUpsRouter } = await import("./index.js");
const { clearConfigCache } = await import("../ruleViews.js");

const base = {
  org_id: ORG, status: "new", outcome: null, active_count: 0, contacted_at: null, closed_at: null, assignee_id: null, version: 3,
  driver_samsara_id: null, driver_name: null,
  due_at: null, snoozed_until: null, snoozed_at: null, snooze_reason: null, outcome_code: null,
  source_kind: null, source_id: null, run_id: null, escalation_level: 0, escalated_at: null, closed_by_policy: null,
};
const FOLLOW_UPS = [
  // A trailer: the driver is reached through the trailer's truck (D-WD15, "trailer pairing").
  { ...base, id: FU_ATIS, rule_key: "atis", category: "maintenance", severity: "normal", subject_kind: "trailer", subject_samsara_id: "s-tr", subject_name: "R535973",
    warning_count: 5, active_count: 1, first_at: "2026-11-24T10:00:00Z", last_at: "2026-11-26T10:00:00Z" },
  { ...base, id: FU_ROUTE, rule_key: "alert:77", category: "route", severity: "normal", subject_kind: "truck", subject_samsara_id: "s-v", subject_name: "847",
    warning_count: 3, first_at: "2026-11-20T10:00:00Z", last_at: "2026-11-26T09:00:00Z" },
  { ...base, id: FU_SAFETY, rule_key: "safety_serious", category: "safety", severity: "high", subject_kind: "driver", subject_samsara_id: "s-d2", subject_name: "Ana Safe",
    warning_count: 1, first_at: "2026-11-26T08:00:00Z", last_at: "2026-11-26T08:00:00Z" },
  { ...base, id: FU_STOP, rule_key: "lamp_stop", category: "maintenance", severity: "urgent", subject_kind: "truck", subject_samsara_id: "s-v", subject_name: "847",
    warning_count: 1, active_count: 1, first_at: "2026-11-26T11:00:00Z", last_at: "2026-11-26T11:00:00Z" },
];

// ORC-C3: the trailer line's messages — one a playbook tagged with the case, one a person texted its driver
// untagged, and the driver's reply (D-ORC17). Status comes from the events, never a column.
const MSG_TAGGED = "00000000-0000-4000-8000-0000000000c1";
const MSG_PERSON = "00000000-0000-4000-8000-0000000000c2";
const MSG_REPLY = "00000000-0000-4000-8000-0000000000c3";
const msg = (o: Record<string, unknown>) => ({
  org_id: ORG, channel: "sms", direction: "outbound", counterpart_kind: "driver", counterpart_address: "+15125550134", driver_id: DRIVER, vehicle_id: null,
  case_id: null, subject: null, body: "Trailer R535973's tire lamp keeps coming on.", author_kind: "user", author_ref: USER, occurred_at: "2026-11-25T09:00:00Z", ...o,
});
const COMMUNICATIONS = [
  msg({ id: MSG_TAGGED, channel: "driver_app", case_id: FU_ATIS, author_kind: "policy", author_ref: "policy:tires", occurred_at: "2026-11-25T08:00:00Z" }),
  msg({ id: MSG_PERSON }),
  msg({ id: MSG_REPLY, direction: "inbound", author_kind: "counterpart", author_ref: null, body: "Checked it, left rear outer was low.", occurred_at: "2026-11-25T09:20:00Z" }),
];
const COMMUNICATION_EVENTS = [
  { org_id: ORG, communication_id: MSG_TAGGED, kind: "sent", occurred_at: "2026-11-25T08:00:00Z" },
  { org_id: ORG, communication_id: MSG_TAGGED, kind: "read", occurred_at: "2026-11-25T08:04:00Z" },
  { org_id: ORG, communication_id: MSG_PERSON, kind: "delivered", occurred_at: "2026-11-25T09:00:10Z" },
];

// ORC-C3 with ORC-K4a: a playbook run behind the trailer line in one test — the engine's tables, read only
// through ops' readers. It noticed, counted twice, and ended held `attempts_exhausted`.
const RUN = "00000000-0000-4000-8000-0000000000f1";
const RUN_CREATED = "2026-11-24T10:00:00Z";
const OPS_RUNS = [
  { org_id: ORG, id: RUN, created_at: RUN_CREATED, playbook_key: "tires", playbook_version: 1, state: "held", outcome: null, reason: "attempts_exhausted",
    due_at: RUN_CREATED, ended_at: "2026-11-24T11:00:00Z", updated_at: "2026-11-24T11:00:00Z" },
];
const opsStep = (n: number, kind: string, outcome: string, hold_reason: string | null, created_at: string, detail: Record<string, unknown> = {}) => ({
  org_id: ORG, run_id: RUN, run_created_at: RUN_CREATED, id: `00000000-0000-4000-8000-0000000009${String(n).padStart(2, "0")}`, kind, outcome, hold_reason,
  step_key: kind, attempt: 1, mode: "watch", principal: "policy:tires", action_id: null, detail, created_at,
});
const OPS_STEPS = [
  opsStep(1, "detect", "done", null, "2026-11-24T10:00:00Z", { playbook: "tires", driverId: DRIVER }),
  opsStep(2, "verify", "held", "counting", "2026-11-24T10:01:00Z"),
  opsStep(3, "verify", "held", "counting", "2026-11-24T10:02:00Z"),
];

/** Rows that survive the query's own eq / neq / in filters — so a test sees what the filters would return. */
function filtered(rows: Record<string, unknown>[], q: RecordedQuery): Record<string, unknown>[] {
  return rows.filter((r) =>
    q.ops.every((op) => {
      const [col, val] = op.args as [string, unknown];
      if (typeof col !== "string" || !(col in r)) return true;
      if (op.method === "eq") return r[col] === val;
      if (op.method === "neq") return r[col] !== val;
      if (op.method === "in") return (val as unknown[]).includes(r[col]);
      return true;
    }),
  );
}

const WARNINGS = [
  { id: "00000000-0000-4000-8000-0000000000e1", source: "safety", source_key: "evt-1", kind: "safety_serious", subject_kind: "driver", vehicle_samsara_id: "s-v",
    trailer_samsara_id: null, driver_samsara_id: "s-d2", unit_name: "847", driver_name: "Ana Safe", label: "SevereSpeeding", happened_at: "2026-11-26T08:00:00Z",
    ended_at: "2026-11-26T08:00:00Z", still_active: false, samsara_url: "https://cloud.samsara.com/o/1/safety/evt-1", detail: { eventState: "needsCoaching", hasVideo: true },
    updated_at: "2026-11-26T08:05:00Z", org_id: ORG },
  { id: "00000000-0000-4000-8000-0000000000e2", source: "safety", source_key: "evt-crash", kind: "safety_serious", subject_kind: "driver", vehicle_samsara_id: "s-v",
    trailer_samsara_id: null, driver_samsara_id: "s-d2", unit_name: "847", driver_name: "Ana Safe", label: "Crash", happened_at: "2026-11-26T08:30:00Z",
    ended_at: "2026-11-26T08:30:00Z", still_active: false, samsara_url: "https://cloud.samsara.com/o/1/safety/evt-crash", detail: { hasVideo: true },
    updated_at: "2026-11-26T08:35:00Z", org_id: ORG },
  { id: "00000000-0000-4000-8000-0000000000e3", source: "alert", source_key: "https://cloud.samsara.com/o/1/fleet/workflows/incidents/77/1/s-v/1", kind: "alert:77",
    subject_kind: "truck", vehicle_samsara_id: "s-v", trailer_samsara_id: null, driver_samsara_id: "s-d1", unit_name: "847", driver_name: "Angel Perez",
    label: "Out of route", happened_at: "2026-11-25T10:00:00Z", ended_at: "2026-11-25T11:00:00Z", still_active: false,
    samsara_url: "https://cloud.samsara.com/o/1/fleet/workflows/incidents/77/1/s-v/1", detail: { triggerIds: [1027] }, updated_at: "2026-11-25T11:05:00Z", org_id: ORG },
];
const ROUTE_WARNING = "00000000-0000-4000-8000-0000000000e3";

let lampRows: Record<string, unknown>[] = [];
/** Roster drivers marked "Shared login, not a person" (0667) for one test. */
let sharedLogins = new Set<string>();
/** Per-test changes to a follow-up row, by id. */
let rowPatch: Record<string, Record<string, unknown>> = {};
const BILL_BYTES = Buffer.from("%PDF-1.7 a shop's bill");
const BILL_SHA = createHash("sha256").update(BILL_BYTES).digest("hex");
const BILL_SOURCE = "00000000-0000-4000-8000-0000000000b5";
const BILL = "00000000-0000-4000-8000-0000000000b1";
const CASE_BILLS = [
  { id: BILL, follow_up_id: FU_STOP, file_name: "inv-a100.pdf", mailbox: "bills@example.test", received_at: "2026-12-10T14:00:00Z",
    hand_off_reason: "nothing_open", file_sha256: BILL_SHA, document_source_id: BILL_SOURCE },
];
const code = (spn: number, module = 0) => ({ module, moduleName: "Engine #1", spn, fmi: 3, description: "Engine Coolant Level 1", fmiDescription: null, makerSpecific: false, occurrences: 2 });

beforeEach(() => {
  surfaceGrants = {};
  lampRows = [];
  sharedLogins = new Set();
  rowPatch = {};
  samsara.codes.mockReset();
  offRoute.view.mockReset();
  rpcResult = { follow_up_id: FU_ROUTE, from_status: "new", to_status: "called", version: 4 };
  audit.mockClear();
  samsara.video.mockClear();
  holders.fn.mockReset();
  holders.fn.mockImplementation(async (_a, _o, surface) => (surface === "maintenance.follow-ups" ? [USER, OTHER] : [DISPATCHER]));
  clearConfigCache();
  rec = createSupabaseRecorder({
    tables: {
      org_role_surface_access: (q) => {
        const role = q.filters().find((f) => f.col === "role")?.val as string;
        return Object.entries(surfaceGrants[role] ?? {}).map(([surface_key, allowed]) => ({ role, surface_key, allowed }));
      },
      user_surface_access: [],
      follow_ups: (q) => filtered(FOLLOW_UPS.map((r) => ({ ...r, ...rowPatch[r.id] })), q),
      follow_up_rules: [],
      follow_up_actions: [
        { id: "00000000-0000-4000-8000-0000000000a1", action: "called", note: "Driver checked the tire", actor_id: USER, policy: null, created_at: "2026-11-26T12:00:00Z" },
        // 0695: a playbook's rung — no person, the policy principal named (D-ORC22, AI-NATIVE §10).
        { id: "00000000-0000-4000-8000-0000000000a2", action: "escalated", note: null, actor_id: null, policy: "policy:low_fuel", created_at: "2026-11-26T12:30:00Z" },
      ],
      samsara_warnings: (q) => filtered([...WARNINGS, ...lampRows], q),
      communications: (q) => filtered(COMMUNICATIONS, q),
      communication_events: (q) => filtered(COMMUNICATION_EVENTS, q),
      // 0770 (lane B audit B#3): the bills handed to a `play:repair_bills` case, their reads and stored files.
      repair_bill_mails: (q) => filtered(CASE_BILLS, q),
      document_sources: [{ id: BILL_SOURCE, storage_path: "org/src/source-x", sha256: BILL_SHA, mime: "application/pdf" }],
      document_reads: [{ id: "read-1", status: "done", failure_code: null, result: { invoiceNumber: "A-100", total: "1,234.50", vendor: { name: "Example Truck Repair" } }, evidence: null }],
      ops_playbook_runs: (q) => filtered(OPS_RUNS, q),
      ops_playbook_steps: (q) => [...filtered(OPS_STEPS, q)].reverse(),
      trailers: [{ id: TRAILER, samsara_asset_id: "s-tr", unit_number: "R535973", assigned_vehicle_id: TRUCK }],
      vehicles: [{ id: TRUCK, samsara_vehicle_id: "s-v", unit_number: "847", assigned_driver_id: DRIVER }],
      drivers: (q) =>
        filtered(
          [
            { id: DRIVER, samsara_driver_id: "s-d1", first_name: "Angel", last_name: "Perez", phone: "512-555-0134" },
            { id: SAFE_DRIVER, samsara_driver_id: "s-d2", first_name: "Ana", last_name: "Safe", phone: null },
          ].map((d) => ({ ...d, is_shared_login: sharedLogins.has(d.id) })),
          q,
        ),
    },
    storage: { download: async () => ({ data: new Blob([BILL_BYTES]), error: null }) },
    rpc: (fn: string) => {
      if (fn === "transition_follow_up" || fn === "act_on_follow_ups") return rpcResult;
      if (fn === "org_member_directory")
        return [
          { user_id: USER, full_name: "Mira Desk", email: "mira@example.test", role: "technician" },
          { user_id: OTHER, full_name: "Ozzie Shop", email: "oz@example.test", role: "fleet_manager" },
          { user_id: DISPATCHER, full_name: "Dana Loads", email: "dana@example.test", role: "dispatcher" },
        ];
      return null;
    },
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads the JSON answer by field; the schemas are asserted separately
async function call(role: UserRole, method: string, path: string, body?: unknown, deps?: Parameters<typeof followUpsRouter>[0]): Promise<{ status: number; json: any; type?: string; bytes?: Buffer }> {
  const app = express();
  app.use(express.json());
  app.use("/api/follow-ups", followUpsRouter(deps));
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, headers: { "content-type": "application/json", "x-role": role }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const type = res.headers.get("content-type") ?? "";
    if (!type.includes("json")) return { status: res.status, json: null, type, bytes: Buffer.from(await res.arrayBuffer()) };
    return { status: res.status, json: await res.json().catch(() => null), type };
  } finally {
    await closeTestServer(server);
  }
}

const SURFACE_TABLES = ["org_role_surface_access", "user_surface_access"];
/**
 * Every desk's lines as a fleet manager (who holds all three) reads them — for the per-line promises that do
 * not depend on the desk (who to call, the colour, the label). Each answer is schema-checked.
 */
async function everyDesk(query = ""): Promise<{ lines: any[] }> { // eslint-disable-line @typescript-eslint/no-explicit-any -- as `call`
  const lines = [];
  for (const desk of ["maintenance", "safety", "dispatch"]) {
    const r = await call("fleet_manager", "GET", `/api/follow-ups?desk=${desk}${query ? `&${query}` : ""}`);
    expect(r.status, desk).toBe(200);
    expect(followUpListSchema.safeParse(r.json).success, desk).toBe(true);
    lines.push(...r.json.lines);
  }
  return { lines };
}
const categoryFilter = () => rec.forTable("follow_ups").map((q) => q.ops.find((o) => o.method === "in" && o.args[0] === "category")?.args[1]);

describe("GET /api/follow-ups — the desk's list", () => {
  it("gives the shop its own desk — maintenance alone since D-ORC92 — newest warning first, with who to call and which record named them (D-ORC41)", async () => {
    const r = await call("technician", "GET", "/api/follow-ups");
    expect(r.status).toBe(200);
    expect(followUpListSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.desk).toBe("maintenance");
    expect(r.json.categories).toEqual(["maintenance"]);
    // A technician is no on-call role: no on-call tab at all, rather than a zero.
    expect(r.json.onCall).toBeNull();
    // last_at 11:00, 10:00 — newest first, severity only breaks a tie (D-WD18).
    expect(r.json.lines.map((l: { id: string }) => l.id)).toEqual([FU_STOP, FU_ATIS]);
    for (const f of categoryFilter()) expect(f).toEqual(["maintenance"]);
    const atis = r.json.lines.find((l: { id: string }) => l.id === FU_ATIS);
    expect(atis.trailer).toEqual({ id: TRAILER, number: "R535973" });
    expect(atis.truck).toEqual({ id: TRUCK, number: "847" });
    expect(atis.driver).toEqual({ id: DRIVER, name: "Angel Perez", phone: "512-555-0134", source: "trailer_pairing" });
    expect(atis.ruleLabel).toBe("Trailer tire losing air (ATIS lamp)");
    expect(r.json.counts).toMatchObject({ maintenance: 2 });
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("labels an alert rule's line with its Samsara configuration's own name, on the Route desk", async () => {
    const r = await call("fleet_manager", "GET", "/api/follow-ups?desk=dispatch");
    expect(r.json.lines.find((l: { id: string }) => l.id === FU_ROUTE).ruleLabel).toBe("Out of route");
  });

  it("gives a safety manager the safety desk — safety and compliance — and the count of every desk's urgent cases (D-ORC41, Q-ORC12)", async () => {
    const r = await call("safety_manager", "GET", "/api/follow-ups");
    expect(r.status).toBe(200);
    expect(followUpListSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.desk).toBe("safety");
    expect(r.json.categories).toEqual(["safety", "compliance"]);
    expect(r.json.lines.map((l: { id: string }) => l.id)).toEqual([FU_SAFETY]);
    // FU_STOP is the one urgent case on another desk.
    expect(r.json.onCall).toBe(1);
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("lists an on-call safety manager the other desks' URGENT cases alone, asked of the database as urgent", async () => {
    const r = await call("safety_manager", "GET", "/api/follow-ups?category=on_call");
    expect(r.status).toBe(200);
    expect(followUpListSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.lines.map((l: { id: string }) => l.id)).toEqual([FU_STOP]);
    expect(rec.forTable("follow_ups")[0]!.filters()).toEqual(expect.arrayContaining([{ col: "severity", val: "urgent" }]));
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("refuses the on-call list to a role that is not on call, and a desk to a role without its screen", async () => {
    expect((await call("technician", "GET", "/api/follow-ups?category=on_call")).status).toBe(403);
    expect((await call("technician", "GET", "/api/follow-ups?desk=safety")).status).toBe(403);
    expect((await call("safety_manager", "GET", "/api/follow-ups?desk=maintenance")).status).toBe(403);
    expect(rec.forTable("follow_ups")).toHaveLength(0);
  });

  it("gives a dispatcher Route and idling (D-ORC92) — the query asks for nothing else", async () => {
    const r = await call("dispatcher", "GET", "/api/follow-ups?category=all");
    expect(r.status).toBe(200);
    expect(r.json.categories).toEqual(["route", "idling"]);
    expect(r.json.lines.map((l: { id: string }) => l.id)).toEqual([FU_ROUTE]);
    for (const f of categoryFilter()) expect(f).toEqual(["route", "idling"]);
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("refuses a dispatcher the safety category instead of answering with an empty list", async () => {
    expect((await call("dispatcher", "GET", "/api/follow-ups?category=safety")).status).toBe(403);
    expect(rec.forTable("follow_ups")).toHaveLength(0);
  });

  it("refuses a role with neither screen at the door", async () => {
    expect((await call("recruiter", "GET", "/api/follow-ups")).status).toBe(403);
  });

  it("never names a shared login as the person to call, nor groups its lines under it as a person", async () => {
    sharedLogins = new Set([DRIVER, SAFE_DRIVER]);
    const r = { json: await everyDesk() };
    const line = (id: string) => r.json.lines.find((l: { id: string }) => l.id === id);
    // The truck the shop's login holds, and the trailer paired with it: the unit stays, the person does not.
    expect(line(FU_ROUTE).truck).toEqual({ id: TRUCK, number: "847" });
    expect(line(FU_ROUTE).driver).toBeNull();
    expect(line(FU_ROUTE).personKey).toBeNull();
    expect(line(FU_ATIS).trailer).toEqual({ id: TRAILER, number: "R535973" });
    expect(line(FU_ATIS).driver).toBeNull();
    expect(line(FU_ATIS).personKey).toBeNull();
    // A driver line opened before the login was flagged names nobody, and never falls back to Samsara's id.
    expect(line(FU_SAFETY).inRoster).toBe(true);
    expect(line(FU_SAFETY).driver).toBeNull();
    expect(line(FU_SAFETY).personKey).toBeNull();
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("falls back from a shared login on the truck to the person Samsara named on the warning", async () => {
    sharedLogins = new Set([DRIVER]);
    rowPatch = { [FU_ROUTE]: { driver_samsara_id: "s-d2", driver_name: "Ana Safe" } };
    const r = await call("fleet_manager", "GET", "/api/follow-ups?desk=dispatch");
    const route = r.json.lines.find((l: { id: string }) => l.id === FU_ROUTE);
    expect(route.driver).toEqual({ id: SAFE_DRIVER, name: "Ana Safe", phone: null, source: "samsara" });
    expect(route.personKey).toBe(`driver:${SAFE_DRIVER}`);
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("filters Mine on the caller's own id", async () => {
    await call("technician", "GET", "/api/follow-ups?mine=1&status=closed");
    const list = rec.forTable("follow_ups")[0]!;
    expect(list.filters()).toEqual(expect.arrayContaining([{ col: "assignee_id", val: USER }, { col: "status", val: "closed" }]));
  });
});

describe("GET /api/follow-ups — every line carries its case colour (OPERATIONS-ORCHESTRATOR-PLAN D-ORC9)", () => {
  it("colours each line by the shared rule, with its reason, its source and its ladder", async () => {
    rowPatch = {
      [FU_ATIS]: { escalation_level: 2, escalated_at: "2026-11-26T12:00:00Z" },
      [FU_ROUTE]: { source_kind: "samsara_warning", source_id: ROUTE_WARNING },
    };
    const r = { json: await everyDesk() };
    const by = (id: string) => r.json.lines.find((l: { id: string }) => l.id === id);
    expect(by(FU_STOP)).toMatchObject({ colour: "red", colourReason: "critical" }); // urgent = critical (D-ORC12)
    expect(by(FU_ATIS)).toMatchObject({ colour: "red", colourReason: "escalated", escalationLevel: 2, escalatedAt: "2026-11-26T12:00:00.000Z" });
    expect(by(FU_ROUTE)).toMatchObject({ colour: "yellow", colourReason: "waiting", source: { kind: "samsara_warning", id: ROUTE_WARNING }, runId: null });
    expect(by(FU_SAFETY).source).toBeNull(); // a rule line: its source is its warnings
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("colours a playbook's case from its run, read through ops' index: a run out of attempts is red for that (ORC-C3)", async () => {
    rowPatch = { [FU_ATIS]: { rule_key: "play:tires", run_id: RUN } };
    const r = await call("technician", "GET", "/api/follow-ups");
    expect(followUpListSchema.safeParse(r.json).success).toBe(true);
    const atis = r.json.lines.find((l: { id: string }) => l.id === FU_ATIS);
    expect(atis).toMatchObject({ colour: "red", colourReason: "attempts_exhausted", runId: RUN });
    expect(rec.forTable("ops_playbook_runs")[0]?.ops.find((o) => o.method === "in")?.args).toEqual(["id", [RUN]]);
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("a desk of rule lines asks the engine nothing", async () => {
    await call("technician", "GET", "/api/follow-ups");
    expect(rec.forTable("ops_playbook_runs")).toHaveLength(0);
  });

  it("names a playbook's close, and colours a person's close by its outcome", async () => {
    rowPatch = {
      [FU_ROUTE]: { status: "closed", outcome: "fixed", closed_at: "2026-11-26T13:00:00Z", closed_by_policy: "policy:out_of_route" },
      [FU_ATIS]: { status: "closed", outcome: "not_a_problem", closed_at: "2026-11-26T12:00:00Z", outcome_code: "false_alert" },
    };
    const r = { json: await everyDesk("status=closed") };
    const by = (id: string) => r.json.lines.find((l: { id: string }) => l.id === id);
    expect(by(FU_ROUTE)).toMatchObject({ colour: "green", colourReason: "closed_fixed", closedByPolicy: "policy:out_of_route" });
    expect(by(FU_ATIS)).toMatchObject({ colour: "gray", colourReason: "closed_not_a_problem", closedByPolicy: null });
  });
});

describe("GET /api/follow-ups/:id — one line", () => {
  it("answers a dispatcher's request for a safety line as missing, so categories cannot be probed", async () => {
    expect((await call("dispatcher", "GET", `/api/follow-ups/${FU_SAFETY}`)).status).toBe(404);
  });

  it("answers the shop's request for a safety line as missing too — the shop's desk is maintenance and idling (D-ORC41)", async () => {
    expect((await call("technician", "GET", `/api/follow-ups/${FU_SAFETY}`)).status).toBe(404);
  });

  it("opens an urgent maintenance case to an on-call safety manager, read-only, and never a normal one (Q-ORC12)", async () => {
    const r = await call("safety_manager", "GET", `/api/follow-ups/${FU_STOP}`);
    expect(r.status).toBe(200);
    expect(followUpDetailSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.canAct).toBe(false);
    expect((await call("safety_manager", "GET", `/api/follow-ups/${FU_ATIS}`)).status).toBe(404);
    expect((await call("safety_manager", "POST", `/api/follow-ups/${FU_STOP}/actions`, { action: "called", version: 3 })).status).toBe(403);
    expect(asksTheDatabase()).toBe(false);
  });

  it("gives a playbook case's drawer its playbook's own words for its holds, from the declarations the runner loads (ORC-C4)", async () => {
    rowPatch = { [FU_ATIS]: { rule_key: "play:tires", run_id: RUN } };
    const playbooks = () => [{ key: "tires", holdLabels: { counting: "Counting the lamp's comebacks" } }, { key: "idling", holdLabels: { in_shop: "In the shop" } }];
    const r = await call("technician", "GET", `/api/follow-ups/${FU_ATIS}`, undefined, { playbooks });
    expect(followUpDetailSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.holdLabels).toEqual({ counting: "Counting the lamp's comebacks" });
    // A rule line has no run, and no words to give.
    expect((await call("technician", "GET", `/api/follow-ups/${FU_STOP}`, undefined, { playbooks })).json.holdLabels).toEqual({});
  });

  it("lists every bill handed to a bills case in its drawer, and asks the bills ledger nothing for any other case (0770, B#3)", async () => {
    rowPatch = { [FU_STOP]: { rule_key: "play:repair_bills" } };
    const r = await call("technician", "GET", `/api/follow-ups/${FU_STOP}`);
    expect(followUpDetailSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.bills).toEqual([{
      id: BILL, fileName: "inv-a100.pdf", mailbox: "bills@example.test", receivedAt: "2026-12-10T14:00:00Z",
      reason: "No open work order for this truck at this shop", invoiceNumber: "A-100", total: "1,234.50", vendorName: "Example Truck Repair", hasFile: true,
    }]);
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
    rowPatch = {};
    const before = rec.forTable("repair_bill_mails").length;
    expect((await call("technician", "GET", `/api/follow-ups/${FU_STOP}`)).json.bills).toEqual([]);
    expect(rec.forTable("repair_bill_mails")).toHaveLength(before);
  });

  it("opens a bill's file from its case's drawer, and a case the caller cannot see opens nothing (0770, B#3)", async () => {
    rowPatch = { [FU_STOP]: { rule_key: "play:repair_bills" } };
    const r = await call("technician", "GET", `/api/follow-ups/${FU_STOP}/bills/${BILL}/file`);
    expect(r.status).toBe(200);
    expect(r.type).toBe("application/pdf");
    expect(r.bytes!.equals(BILL_BYTES)).toBe(true);
    expect(rec.forTable("repair_bill_mails").at(-1)!.filters()).toEqual(expect.arrayContaining([{ col: "follow_up_id", val: FU_STOP }, { col: "id", val: BILL }]));
    // A bill id that is not on this case answers as missing.
    expect((await call("technician", "GET", `/api/follow-ups/${FU_STOP}/bills/not-a-bill/file`)).status).toBe(404);
    // A dispatcher does not see a maintenance case, so its bills do not exist for them either.
    expect((await call("dispatcher", "GET", `/api/follow-ups/${FU_STOP}/bills/${BILL}/file`)).status).toBe(404);
  });

  it("gives the warnings newest first with their video ids, and the history by name", async () => {
    const r = await call("safety_manager", "GET", `/api/follow-ups/${FU_SAFETY}`);
    expect(r.status).toBe(200);
    expect(followUpDetailSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.canAct).toBe(true);
    // The drawer's call script is the rule's own (D-WD28), read from the catalogue.
    expect(r.json.script).toEqual(FIXED_RULES.find((x) => x.key === "safety_serious")?.script);
    expect(r.json.warnings.map((w: { videoEventId: string }) => w.videoEventId)).toEqual(["evt-crash", "evt-1"]);
    expect(r.json.warnings[1].coachingState).toBe("needsCoaching");
    expect(r.json.actions[0]).toMatchObject({ action: "called", actorName: "Mira Desk", note: "Driver checked the tire" });
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("names a playbook's act by the playbook, never as a person (0695)", async () => {
    const r = await call("safety_manager", "GET", `/api/follow-ups/${FU_SAFETY}`);
    expect(followUpDetailSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.actions[1]).toMatchObject({ action: "escalated", actorName: "Automatic check · low fuel", policy: "policy:low_fuel" });
    expect(r.json.actions[0].policy).toBeNull();
  });

  it("lists the case's messages, tagged or to its driver, with who wrote each and its derived status (ORC-C3)", async () => {
    const r = await call("technician", "GET", `/api/follow-ups/${FU_ATIS}`);
    expect(followUpDetailSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.communications.map((c: { id: string; author: string; status: string; tagged: boolean }) => [c.id, c.author, c.status, c.tagged])).toEqual([
      [MSG_REPLY, "Angel Perez", "unknown", false],
      [MSG_PERSON, "Mira Desk", "delivered", false],
      [MSG_TAGGED, "Automatic check · tires", "read", true],
    ]);
    // The untagged ones are asked by the line's roster driver and units, the org's alone.
    const byDriver = rec.forTable("communications").find((q) => q.ops.some((o) => o.method === "in" && o.args[0] === "driver_id"));
    expect(byDriver?.ops.find((o) => o.method === "in")?.args[1]).toEqual([DRIVER]);
    const byUnit = rec.forTable("communications").find((q) => q.ops.some((o) => o.method === "in" && o.args[0] === "vehicle_id"));
    expect(byUnit?.ops.find((o) => o.method === "in")?.args[1]).toEqual([TRUCK, TRAILER]);
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("gives a playbook's case its run's history, oldest first, with only the detail a screen may show (ORC-C3, ORC-K4a)", async () => {
    rowPatch = { [FU_ATIS]: { rule_key: "play:tires", run_id: RUN } };
    const r = await call("technician", "GET", `/api/follow-ups/${FU_ATIS}`);
    expect(followUpDetailSchema.safeParse(r.json).success).toBe(true);
    expect(r.json.line).toMatchObject({ colour: "red", colourReason: "attempts_exhausted" });
    expect(r.json.run.run).toMatchObject({ id: RUN, playbookKey: "tires", state: "held", reason: "attempts_exhausted" });
    expect(r.json.run.steps.map((s: { kind: string; holdReason: string | null }) => [s.kind, s.holdReason])).toEqual([["detect", null], ["verify", "counting"], ["verify", "counting"]]);
    // The runner's notebook (`playbook`, `driverId`) is not a screen's to show (runTimeline.ts).
    expect(r.json.run.steps[0].detail).toEqual({});
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("a rule line has no run, and its drawer asks the engine nothing", async () => {
    const r = await call("technician", "GET", `/api/follow-ups/${FU_ATIS}`);
    expect(r.json.run).toBeNull();
    expect(rec.forTable("ops_playbook_runs")).toHaveLength(0);
  });

  it("lets the auditor read and says it cannot act", async () => {
    const r = await call("auditor", "GET", `/api/follow-ups/${FU_ATIS}`);
    expect(r.status).toBe(200);
    expect(r.json.canAct).toBe(false);
  });
});

const acts = () => rec.rpcs().filter((c) => c.fn === "act_on_follow_ups");
const asksTheDatabase = () => rec.rpcs().some((c) => c.fn === "act_on_follow_ups" || c.fn === "transition_follow_up");

describe("POST /api/follow-ups/:id/actions — one act through act_on_follow_ups (0665)", () => {
  it("passes the actor, the act and the version the person saw", async () => {
    const r = await call("dispatcher", "POST", `/api/follow-ups/${FU_ROUTE}/actions`, { action: "called", version: 3 });
    expect(r.status).toBe(200);
    expect(acts()[0]?.args).toEqual({
      p_org_id: ORG, p_actor_id: USER,
      p_items: [{ id: FU_ROUTE, version: 3, action: "called", note: null, assignee_id: null, due_at: null, outcome_code: null, snoozed_until: null, snooze_reason: null }],
    });
  });

  it("carries a call-back time, a snooze and an outcome code to the function", async () => {
    await call("technician", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "no_answer", version: 3, dueAt: "2026-12-01T14:00:00.000Z" });
    await call("technician", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "snoozed", version: 3, snoozedUntil: "2026-12-03T00:00:00.000Z", snoozeReason: "unit_in_shop" });
    await call("technician", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "closed_fixed", version: 3, outcomeCode: "part_replaced" });
    expect(acts().map((c) => (c.args as { p_items: Record<string, unknown>[] }).p_items[0])).toEqual([
      expect.objectContaining({ action: "no_answer", due_at: "2026-12-01T14:00:00.000Z" }),
      expect.objectContaining({ action: "snoozed", snoozed_until: "2026-12-03T00:00:00.000Z", snooze_reason: "unit_in_shop" }),
      expect.objectContaining({ action: "closed_fixed", outcome_code: "part_replaced" }),
    ]);
  });

  it("refuses a close that does not say what was done, and never asks 0653's old door (C2 removed the workaround)", async () => {
    const r = await call("technician", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "closed_fixed", version: 3 });
    expect(r.status).toBe(400);
    expect(asksTheDatabase()).toBe(false);
  });

  it("gives a line only to somebody who can open it", async () => {
    expect((await call("technician", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "assigned", version: 3, assigneeId: OUTSIDER })).status).toBe(422);
    expect(asksTheDatabase()).toBe(false);
    expect((await call("technician", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "assigned", version: 3, assigneeId: OTHER })).status).toBe(200);
    // A dispatcher who holds only the Route screen may be given a Route line, never a maintenance one.
    expect((await call("fleet_manager", "POST", `/api/follow-ups/${FU_ROUTE}/actions`, { action: "assigned", version: 3, assigneeId: DISPATCHER })).status).toBe(200);
    expect((await call("fleet_manager", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "assigned", version: 3, assigneeId: DISPATCHER })).status).toBe(422);
  });

  it("refuses what the page can name before the database is asked", async () => {
    for (const body of [
      { action: "closed_not_a_problem", version: 3 },
      { action: "assigned", version: 3 },
      { action: "snoozed", version: 3, snoozeReason: "home_time" },
      { action: "snoozed", version: 3, snoozedUntil: "2026-12-03T00:00:00.000Z", snoozeReason: "other" },
      { action: "closed_fixed", version: 3, outcomeCode: "false_alert" },
    ]) {
      expect((await call("technician", "POST", `/api/follow-ups/${FU_ATIS}/actions`, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(asksTheDatabase()).toBe(false);
  });

  it("refuses a dispatcher a maintenance line — as missing, before the database is asked", async () => {
    expect((await call("dispatcher", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "called", version: 3 })).status).toBe(404);
    expect(asksTheDatabase()).toBe(false);
  });

  it("refuses the auditor, who reads the desk and changes nothing", async () => {
    expect((await call("auditor", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "called", version: 3 })).status).toBe(403);
    expect(asksTheDatabase()).toBe(false);
  });

  it.each([
    ["WD012", 404],
    ["WD013", 409],
    ["WD014", 422],
    ["WD015", 422],
    ["WD016", 422],
    ["WD017", 422],
  ])("answers the function's %s as %i", async (code, status) => {
    rpcResult = { error: { code, message: code } };
    expect((await call("technician", "POST", `/api/follow-ups/${FU_ATIS}/actions`, { action: "sent_to_shop", version: 3 })).status).toBe(status);
  });
});

describe("POST /api/follow-ups/actions — one act on several lines, all or none", () => {
  it("sends every line in one call, each at the version the person saw", async () => {
    const r = await call("technician", "POST", "/api/follow-ups/actions", {
      action: "called", note: "Talked through all three", items: [{ id: FU_ATIS, version: 3 }, { id: FU_STOP, version: 5 }],
    });
    expect(r.status).toBe(200);
    expect(acts()).toHaveLength(1);
    expect((acts()[0]!.args as { p_items: { id: string; version: number; note: string }[] }).p_items.map((i) => [i.id, i.version, i.note])).toEqual([
      [FU_ATIS, 3, "Talked through all three"], [FU_STOP, 5, "Talked through all three"],
    ]);
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("asks nothing when one line is hidden from the caller, or only readable", async () => {
    expect((await call("dispatcher", "POST", "/api/follow-ups/actions", { action: "called", items: [{ id: FU_ROUTE, version: 3 }, { id: FU_SAFETY, version: 3 }] })).status).toBe(404);
    expect((await call("auditor", "POST", "/api/follow-ups/actions", { action: "called", items: [{ id: FU_ATIS, version: 3 }] })).status).toBe(403);
    expect((await call("technician", "POST", "/api/follow-ups/actions", { action: "called", items: [{ id: "00000000-0000-4000-8000-0000000000ff", version: 1 }] })).status).toBe(404);
    expect(asksTheDatabase()).toBe(false);
  });

  it("refuses a bulk close with no outcome code, the same line twice, and more than 200 lines", async () => {
    expect((await call("technician", "POST", "/api/follow-ups/actions", { action: "closed_fixed", items: [{ id: FU_ATIS, version: 3 }] })).status).toBe(400);
    expect((await call("technician", "POST", "/api/follow-ups/actions", { action: "called", items: [{ id: FU_ATIS, version: 3 }, { id: FU_ATIS, version: 3 }] })).status).toBe(400);
    const many = Array.from({ length: 201 }, (_, k) => ({ id: `00000000-0000-4000-8000-${String(k).padStart(12, "0")}`, version: 1 }));
    expect((await call("technician", "POST", "/api/follow-ups/actions", { action: "called", items: many })).status).toBe(400);
    expect(asksTheDatabase()).toBe(false);
  });
});

describe("GET /api/follow-ups/assignees — who a line can be given to", () => {
  it("lists the holders of the desk that lists the category, by name — and only that desk's (D-ORC41)", async () => {
    const desk = await call("technician", "GET", "/api/follow-ups/assignees?category=maintenance");
    expect(desk.json.people).toEqual([{ id: USER, name: "Mira Desk" }, { id: OTHER, name: "Ozzie Shop" }]);
    const route = await call("fleet_manager", "GET", "/api/follow-ups/assignees?category=route");
    expect(route.json.people.map((p: { name: string }) => p.name)).toEqual(["Dana Loads"]);
    expect(holders.fn.mock.calls.map((c) => c[2])).toEqual(["maintenance.follow-ups", "dispatch.route-follow-ups"]);
  });

  it("answers only somebody who may act on that category", async () => {
    expect((await call("auditor", "GET", "/api/follow-ups/assignees?category=maintenance")).status).toBe(403);
    expect((await call("dispatcher", "GET", "/api/follow-ups/assignees?category=safety")).status).toBe(403);
    expect((await call("technician", "GET", "/api/follow-ups/assignees")).status).toBe(400);
  });
});

describe("GET /api/follow-ups/:id/video/:eventId — fresh from Samsara, never stored", () => {
  it("refuses an event that is not this follow-up's without asking Samsara", async () => {
    expect((await call("safety_manager", "GET", `/api/follow-ups/${FU_SAFETY}/video/evt-elsewhere`)).status).toBe(404);
    expect(samsara.video).not.toHaveBeenCalled();
  });

  it("never fetches a crash's video — Samsara blurs it for API tokens; open it in Samsara", async () => {
    const r = await call("safety_manager", "GET", `/api/follow-ups/${FU_SAFETY}/video/evt-crash`);
    expect(r.json).toEqual({ restricted: true, samsaraUrl: "https://cloud.samsara.com/o/1/safety/evt-crash" });
    expect(samsara.video).not.toHaveBeenCalled();
  });

  it("returns the signed links for this org's event", async () => {
    const r = await call("safety_manager", "GET", `/api/follow-ups/${FU_SAFETY}/video/evt-1`);
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ restricted: false, urls: [{ url: "https://us4-safetymediadelivery.samsara.com/clip.mp4?exp=1", input: "dashcamForwardFacing" }] });
    expect(samsara.video).toHaveBeenCalledWith(rec.client, {}, ORG, "evt-1");
  });
});

describe("GET /api/follow-ups/:id/codes — a maintenance truck's codes, never stored", () => {
  const lampRow = (id: string, updated_at: string, codes: unknown[]) => ({
    ...WARNINGS[0], id, source: "lamp", source_key: `s-v:lamp_stop:${updated_at}`, kind: "lamp_stop", subject_kind: "truck", driver_samsara_id: null,
    label: "Red STOP lamp on", happened_at: updated_at, ended_at: null, still_active: true, samsara_url: null, detail: { codes }, updated_at,
  });

  it("reads the truck's codes now and those that came and went since a day before the first warning", async () => {
    samsara.codes.mockResolvedValue({
      asOf: "2026-11-27T10:32:12.000Z",
      lamps: { stop: true, warning: false, emissions: false, protect: false },
      now: [code(111)],
      history: [{ at: "2026-11-26T01:00:00.000Z", codes: [code(111), code(222)] }, { at: "2026-11-26T09:00:00.000Z", codes: [code(111)] }],
    });
    const r = await call("technician", "GET", `/api/follow-ups/${FU_STOP}/codes`);
    expect(r.status).toBe(200);
    expect(followUpTruckCodesSchema.parse(r.json)).toMatchObject({
      source: "samsara",
      now: [{ spn: 111 }],
      cameAndWent: [{ spn: 222, firstSeen: "2026-11-26T01:00:00.000Z", lastSeen: "2026-11-26T01:00:00.000Z" }],
      since: "2026-11-25T11:00:00.000Z",
      sinceCapped: false,
    });
    const [, , org, truck, window] = samsara.codes.mock.calls[0]!;
    expect([org, truck, window.sinceIso]).toEqual([ORG, "s-v", "2026-11-25T11:00:00.000Z"]);
  });

  it("reads nothing for a trailer's follow-up or a route line — they have no engine controllers to ask", async () => {
    expect((await call("technician", "GET", `/api/follow-ups/${FU_ATIS}/codes`)).status).toBe(404);
    expect((await call("fleet_manager", "GET", `/api/follow-ups/${FU_ROUTE}/codes`)).status).toBe(404);
    expect(samsara.codes).not.toHaveBeenCalled();
  });

  it("answers a dispatcher's request for a maintenance truck as missing", async () => {
    surfaceGrants = { dispatcher: { "dispatch.route-follow-ups": true } };
    expect((await call("dispatcher", "GET", `/api/follow-ups/${FU_STOP}/codes`)).status).toBe(404);
    expect(samsara.codes).not.toHaveBeenCalled();
  });

  it("shows the codes kept on the newest lamp row when Samsara does not answer, passing over a row of descriptions only", async () => {
    samsara.codes.mockRejectedValue(new Error("Samsara /fleet/vehicles/stats answered 503"));
    lampRows = [
      lampRow("00000000-0000-4000-8000-0000000000e7", "2026-11-25T08:00:00Z", [code(333)]),
      lampRow("00000000-0000-4000-8000-0000000000e8", "2026-11-26T08:00:00Z", [code(444), code(555, 232)]),
      lampRow("00000000-0000-4000-8000-0000000000e9", "2026-11-26T20:00:00Z", ["Engine Coolant Level 1"]),
    ];
    const r = await call("technician", "GET", `/api/follow-ups/${FU_STOP}/codes`);
    expect(r.status).toBe(200);
    expect(followUpTruckCodesSchema.parse(r.json)).toMatchObject({ source: "stored", asOf: "2026-11-26T08:00:00.000Z", now: [{ spn: 444 }, { spn: 555 }] });
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("says Samsara did not answer when there is nothing kept to show instead", async () => {
    samsara.codes.mockRejectedValue(new Error("Samsara /fleet/vehicles/stats answered 503"));
    const r = await call("technician", "GET", `/api/follow-ups/${FU_STOP}/codes`);
    expect([r.status, r.json.error.code]).toEqual([502, "samsara_unavailable"]);
  });
});

describe("GET /api/follow-ups/:id/route/:warningId — an Out of route warning on our map", () => {
  const VIEW = {
    thresholdMiles: 6, samsara: { happenedAt: "2026-11-25T10:00:00.000Z", endedAt: "2026-11-25T11:00:00.000Z", stillActive: false },
    window: { start: "2026-11-25T09:15:00.000Z", end: "2026-11-25T11:20:00.000Z", capped: false }, path: [], planned: null, notes: [], verdict: null,
  };

  it("marks the Out of route warning as one the drawer can draw", async () => {
    const r = await call("dispatcher", "GET", `/api/follow-ups/${FU_ROUTE}`);
    expect(followUpDetailSchema.parse(r.json).warnings.map((w) => [w.id, w.routeMap])).toEqual([[ROUTE_WARNING, true]]);
  });

  it("draws it for a dispatcher, for our truck, against the configuration's own distance", async () => {
    offRoute.view.mockResolvedValue(VIEW);
    const r = await call("dispatcher", "GET", `/api/follow-ups/${FU_ROUTE}/route/${ROUTE_WARNING}`);
    expect(r.status).toBe(200);
    expect(offRouteViewSchema.parse(r.json)).toEqual(VIEW);
    expect(offRoute.view.mock.calls[0]!.slice(2)).toEqual([
      ORG, ROUTE_WARNING,
      { vehicleId: TRUCK, happenedAt: "2026-11-25T10:00:00.000Z", endedAt: "2026-11-25T11:00:00.000Z", stillActive: false, thresholdMeters: 9656 },
    ]);
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("refuses a warning that is not this follow-up's, or not an alert, before anything is read", async () => {
    expect((await call("fleet_manager", "GET", `/api/follow-ups/${FU_ROUTE}/route/00000000-0000-4000-8000-0000000000e9`)).status).toBe(404);
    expect((await call("fleet_manager", "GET", `/api/follow-ups/${FU_SAFETY}/route/00000000-0000-4000-8000-0000000000e1`)).status).toBe(404);
    expect(offRoute.view).not.toHaveBeenCalled();
  });

  it("refuses an alert whose configuration carries no Out of route distance", async () => {
    samsara.configs.mockResolvedValueOnce([{ id: "77", name: "Out of route", isEnabled: true, triggerTypeIds: [1027] }]);
    expect((await call("dispatcher", "GET", `/api/follow-ups/${FU_ROUTE}/route/${ROUTE_WARNING}`)).status).toBe(404);
    expect(offRoute.view).not.toHaveBeenCalled();
  });

  it("says Samsara did not answer when its configurations cannot be read, rather than calling it no route alert", async () => {
    samsara.configs.mockRejectedValueOnce(new Error("Samsara /alerts/configurations answered 503"));
    const r = await call("dispatcher", "GET", `/api/follow-ups/${FU_ROUTE}/route/${ROUTE_WARNING}`);
    expect([r.status, r.json.error.code]).toEqual([503, "samsara_unavailable"]);
  });

  it("says Samsara did not answer when the view cannot be read", async () => {
    offRoute.view.mockRejectedValue(new Error("Samsara API 503"));
    const r = await call("dispatcher", "GET", `/api/follow-ups/${FU_ROUTE}/route/${ROUTE_WARNING}`);
    expect([r.status, r.json.error.code]).toEqual([502, "samsara_unavailable"]);
  });
});

describe("/api/follow-ups/rules — the admin's alone", () => {
  it("refuses a fleet manager every verb, even granted the screen", async () => {
    surfaceGrants = { fleet_manager: { "maintenance.follow-ups.rules": true } };
    expect((await call("fleet_manager", "GET", "/api/follow-ups/rules")).status).toBe(403);
    expect((await call("fleet_manager", "PUT", "/api/follow-ups/rules/atis", { enabled: false, thresholdCount: 3, windowDays: 7, minActiveHours: 0, category: "maintenance", severity: "normal" })).status).toBe(403);
    expect((await call("fleet_manager", "DELETE", "/api/follow-ups/rules/atis")).status).toBe(403);
    expect(rec.forTable("follow_up_rules").some((q) => q.write)).toBe(false);
  });

  it("lists the fixed kinds and Samsara's configurations with their derived defaults", async () => {
    const r = await call("admin", "GET", "/api/follow-ups/rules");
    expect(r.status).toBe(200);
    expect(followUpRulesSchema.safeParse(r.json).success).toBe(true);
    const route = r.json.rules.find((x: { key: string }) => x.key === "alert:77");
    expect(route).toMatchObject({ category: "route", thresholdCount: 3, overridden: false, samsara: { id: "77", name: "Out of route", isEnabled: true } });
    expect(route.script.say).toMatch(/off the planned route/);
  });

  it("saves one rule whole, org-scoped, and puts it on the Audit page", async () => {
    const rule = { enabled: true, thresholdCount: 5, windowDays: 7, minActiveHours: 0, category: "maintenance", severity: "high" };
    expect((await call("admin", "PUT", "/api/follow-ups/rules/atis", rule)).status).toBe(200);
    const write = rec.forTable("follow_up_rules").find((q) => q.write)!.write!;
    expect(write.payload).toMatchObject({ org_id: ORG, rule_key: "atis", threshold_count: 5, severity: "high", updated_by: USER });
    expect(audit).toHaveBeenCalledWith(rec.client, expect.objectContaining({ action: "settings.follow_up_rule_saved", meta: expect.objectContaining({ ruleKey: "atis" }) }));
    expectOrgScoped(rec, ORG, { exempt: SURFACE_TABLES });
  });

  it("refuses a key that is no rule", async () => {
    const rule = { enabled: true, thresholdCount: 5, windowDays: 7, minActiveHours: 0, category: "maintenance", severity: "high" };
    expect((await call("admin", "PUT", "/api/follow-ups/rules/idling", rule)).status).toBe(404);
  });
});
