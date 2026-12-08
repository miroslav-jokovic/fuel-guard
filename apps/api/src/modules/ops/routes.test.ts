import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { OPS_AI_DAILY_BUDGET_MICRO_USD, definePlaybook, opsActionDecisionResultSchema, opsPlaybookListSchema, opsPlaybookSettingsViewSchema, type UserRole } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../testing/httpServer.js";
import { WEEK_FIGURES, weekTables } from "./weekReads.fixture.js";

/**
 * `/api/ops` (ORC-K4b, ORC-K5) through the shipped gates — only `requireAuth` and the step-up token's
 * signature check are replaced. The promises: the settings are the admin's alone (Q-ORC7); the worker's switch is
 * `off · shadow · on` (D-ORC50) — lowering asks nothing, raising asks for a fresh sign-in and no evidence (audit
 * 2026-12-04 B1); every change is one `ops_save_settings` call plus an audit row; and a held action is decided by the managers of the desk that lists its case, plus admins,
 * never its preparer (Q-ORC23), twice over for a second-approver action.
 */
const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000031";
const ACTION = "00000000-0000-4000-8000-0000000000c1";
const PROMO = "00000000-0000-4000-8000-0000000000e9";
const V1 = "00000000-0000-4000-8000-0000000000b1";
const V2 = "00000000-0000-4000-8000-0000000000b2";
const ZONE = "America/Chicago";
/** The step-up proof the client sends after a password re-entry; its HMAC check is lib/stepUpToken.ts's own. */
const FRESH = { "x-step-up-token": "fresh" };

let rec: SupabaseRecorder;
let tables: Record<string, unknown> = {};
let rpc: Record<string, unknown> = {};
const audit = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));
vi.mock("../../lib/audit.js", () => ({ writeAudit: audit }));
vi.mock("../../lib/stepUpToken.js", () => ({ STEP_UP_TOKEN_HEADER: "x-step-up-token", verifyStepUpToken: (_env: unknown, token: string) => token === "fresh" }));
// D-RW41: one record-approved action beside the real registry, under a key no module will ever declare — so the
// desk route is tested against the declaration's shape, never against a real capability's name.
const RECORD_APPROVED = "testshop.open_approved_order";
vi.mock("@silvicom/shared", async (importOriginal) => {
  const real = await importOriginal<typeof import("@silvicom/shared")>();
  const { z } = await import("zod");
  const recordApproved = real.defineAction({
    key: "testshop.open_approved_order", module: "testshop", target: "testshop.work_order", intent: "open", input: z.object({}),
    risk: "money", approval: "record_approval", recordApproval: { permission: "maintenance.approve_work_orders", where: "Shop › Open work orders" },
    idempotency: "required", timeoutMs: 1_000, auditAction: "testshop.opened", sectionRequired: "maintenance",
  });
  return { ...real, ACTION_REGISTRY: real.buildActionRegistry([...Object.values(real.ACTION_REGISTRY), recordApproved]) };
});
vi.mock("../../middleware/auth.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../middleware/auth.js")>();
  return {
    ...real,
    requireAuth: (req: Request, _res: Response, next: NextFunction) => {
      req.auth = { userId: USER, orgId: ORG, role: req.header("x-role") as UserRole, email: "t@example.test", sections: req.header("x-sections") ? JSON.parse(req.header("x-sections")!) : null } as never;
      next();
    },
  };
});

const { opsRouter } = await import("./routes.js");

const playbook = definePlaybook<Record<string, never>, "not_yet">({
  key: "tires",
  label: "Tire pressure",
  version: 2,
  signals: ["samsara_readings"],
  facts: [],
  holdReasons: ["not_yet"],
  gate: () => ({ act: true }),
  actions: ["messaging.message_driver"],
  recheckAfterMin: 15,
  maxAttempts: 2,
  escalation: [{ afterMin: 30, toRole: "fleet_manager" }, { afterMin: 90, toRole: "admin" }],
  caseCategory: "maintenance",
  severityOf: () => "normal",
  weeklyReport: { metrics: [] },
  limits: { perDriverPerDay: 3, perOrgPerDay: 100 },
});

let extra: (typeof playbook)[] = [];
/** OPS_SHADOW_COUNTS_FROM as the registry hands it in (ORC-I2); empty = no release named. */
let shadowSince: Record<string, string> = {};
/** D-ORC118: instants of wrong-fact cases the worker's own reader would find; none by default. */
let wrongAt: string[] | null = null;

const row = (mode: string, over: Record<string, unknown> = {}) => ({
  playbook_key: "tires", mode, pilot_vehicle_ids: [], holdout_vehicle_ids: [], limits: null, escalation_minutes: null, updated_at: "2026-12-03T10:00:00Z", ...over,
});

beforeEach(() => {
  audit.mockClear();
  extra = [];
  shadowSince = {};
  wrongAt = null;
  tables = { ops_global_switch: [{ disabled: false, reason: null }], ops_playbook_settings: [], ops_promotions: [], ops_actions: [] };
  rpc = { ops_save_settings: [{ mode: "watch", promotion_id: PROMO, updated_at: "2026-12-03T11:00:00Z" }] };
  rec = createSupabaseRecorder({ tables: tables as never, rpc: (fn) => rpc[fn] });
});

const saves = () => rec.rpcs().filter((r) => r.fn === "ops_save_settings").map((r) => r.args as Record<string, unknown>);

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads the JSON answer by field; the schemas are asserted separately
async function call(role: UserRole, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: any }> {
  rec = createSupabaseRecorder({ tables: tables as never, rpc: (fn) => rpc[fn] });
  const app = express();
  app.use(express.json());
  app.use(
    "/api/ops",
    opsRouter({
      contracts: () => [playbook, ...extra],
      timezone: async () => ZONE,
      shadowSince: (k) => shadowSince[k],
      shadowWrongFacts: () => (wrongAt ? async (start, end) => wrongAt!.filter((t) => Date.parse(t) >= Date.parse(start) && Date.parse(t) < Date.parse(end)).length : undefined),
    }),
  );
  const server: Server = await new Promise((resolve) => { const s = app.listen(0, () => resolve(s)); });
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method, headers: { "content-type": "application/json", "x-role": role, ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  } finally {
    await closeTestServer(server);
  }
}

describe("GET /api/ops/playbooks (ORC-K6, for ORC-R2b)", () => {
  it("lists every playbook the runner loads, with what this caller may do with each", async () => {
    tables.ops_playbook_settings = [row("confirm"), row("watch", { playbook_key: "*" })];
    const expected = (canConfigure: boolean, canReview: boolean) => ({
      playbooks: [{ key: "tires", version: 2, label: "Tire pressure", caseCategory: "maintenance", reviewSection: "maintenance", effectiveMode: "watch", canConfigure, canReview }],
    });
    const admin = await call("admin", "GET", "/api/ops/playbooks");
    expect(admin.status).toBe(200);
    expect(opsPlaybookListSchema.parse(admin.json)).toEqual(expected(true, true));
    // The maintenance section's own people review a maintenance check; only the admin configures one (Q-ORC7).
    expect((await call("technician", "GET", "/api/ops/playbooks")).json).toEqual(expected(false, true));
    expect((await call("dispatcher", "GET", "/api/ops/playbooks")).json).toEqual(expected(false, false));
    expectOrgScoped(rec, ORG);
  });
});

describe("/api/ops settings (ORC-K4b) — the admin's alone", () => {
  it("each Automations row's last seven days equal the step records, through the briefing email's own reader (ORC-R5b, D-ORC58)", async () => {
    // Noon on 12/01 in Chicago: the row's week is 11/25–12/01, the week the shared records sit in.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T18:00:00Z") });
    try {
      Object.assign(tables, weekTables());
      const { status, json } = await call("admin", "GET", "/api/ops/playbooks/tires/settings");
      expect(status).toBe(200);
      expect(opsPlaybookSettingsViewSchema.parse(json).week).toEqual({ from: "2026-11-25", to: "2026-12-01", ...WEEK_FIGURES });
      // The window is the carrier's seven days to the end of today, as instants: 11/25 00:00 to 12/02 00:00 CST.
      const closed = rec.forTable("ops_playbook_runs").find((q) => q.filters().some((f) => f.col === "state"))!;
      expect(closed.ops.filter((o) => o.method === "gte" || o.method === "lt").map((o) => o.args)).toEqual(
        expect.arrayContaining([["ended_at", "2026-11-25T06:00:00.000Z"], ["ended_at", "2026-12-02T06:00:00.000Z"]]),
      );
      expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("counts the finished Shadow days since the release that put the worker in Shadow, by the briefing's own reader (ORC-I2, D-ORC111)", async () => {
    // Noon on 12/01 in Chicago. The release went live at 06:17 on 11/25, so that day began under the one before.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-01T18:00:00Z") });
    try {
      const turns = ["2026-11-25T20:00:00+00:00", "2026-11-26T15:00:00+00:00", "2026-11-27T15:00:00+00:00", "2026-12-01T15:00:00+00:00"].map((created_at) => ({ created_at }));
      const week = weekTables();
      tables.ops_playbook_runs = week.ops_playbook_runs;
      // `readShadowDays` asks the turns' times alone; every other step read is the week's.
      tables.ops_playbook_steps = (q: RecordedQuery) =>
        q.ops.find((o) => o.method === "select")?.args[0] === "created_at" ? turns : (week.ops_playbook_steps as (x: RecordedQuery) => unknown[])(q);
      shadowSince = { tires: "2026-11-25T12:17:31.926Z" };
      const { json } = await call("admin", "GET", "/api/ops/playbooks/tires/settings");
      // The 26th and the 27th: the 25th began before the release, and today (12/01) is not over.
      expect(opsPlaybookSettingsViewSchema.parse(json).shadowDays).toEqual({ counted: 2, since: "2026-11-25", needed: 3, wrongFactOn: null });
      expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });

      // D-ORC118: a wrong fact on the 26th, by the worker's own reader, restarts the count and names the day; one today
      // (12/01, not over) is not in the finished days the page counts.
      wrongAt = ["2026-11-26T16:00:00Z"];
      expect(opsPlaybookSettingsViewSchema.parse((await call("admin", "GET", "/api/ops/playbooks/tires/settings")).json).shadowDays).toEqual({ counted: 0, since: "2026-11-25", needed: 3, wrongFactOn: "2026-11-26" });
      wrongAt = ["2026-12-01T16:00:00Z"];
      expect(opsPlaybookSettingsViewSchema.parse((await call("admin", "GET", "/api/ops/playbooks/tires/settings")).json).shadowDays).toEqual({ counted: 2, since: "2026-11-25", needed: 3, wrongFactOn: null });

      shadowSince = {};
      expect(opsPlaybookSettingsViewSchema.parse((await call("admin", "GET", "/api/ops/playbooks/tires/settings")).json).shadowDays).toEqual({ counted: 0, since: null, needed: 3, wrongFactOn: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers the AI budget used today on the carrier's day: this worker's turns, every worker's, and the shared ceiling (Q-ORC36, ORC-R5b)", async () => {
    tables.ops_playbook_steps = [
      { ai: { costMicroUsd: 840_000 }, playbook: "tires" },
      { ai: { costMicroUsd: 160_000 }, playbook: "tires" },
      { ai: { costMicroUsd: 2_000_000 }, playbook: "idling" },
      { ai: null, playbook: "tires" },
    ];
    const { json } = await call("admin", "GET", "/api/ops/playbooks/tires/settings");
    expect(opsPlaybookSettingsViewSchema.parse(json).aiToday).toEqual({ playbookMicroUsd: 1_000_000, orgMicroUsd: 3_000_000, ceilingMicroUsd: OPS_AI_DAILY_BUDGET_MICRO_USD });
    const turns = rec.forTable("ops_playbook_steps")[0]!;
    expect(turns.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "kind", val: "turn" }]));
    // From the carrier's midnight, as the turn's own budget check counts (D-ORC67), never UTC's.
    const since = turns.ops.find((o) => o.method === "gte")!.args;
    expect(since[0]).toBe("created_at");
    expect(new Date(since[1] as string).toLocaleTimeString("en-US", { timeZone: ZONE, hour12: false })).toBe("00:00:00");
  });

  it("only an admin reaches the settings: a fleet manager, who holds settings:manage, is refused (Q-ORC7)", async () => {
    for (const role of ["fleet_manager", "safety_manager", "dispatcher", "auditor"] as UserRole[]) {
      expect((await call(role, "GET", "/api/ops/playbooks/tires/settings")).status).toBe(403);
      expect((await call(role, "PUT", "/api/ops/playbooks/tires/settings", { mode: "act", from: "watch" }, FRESH)).status).toBe(403);
      expect((await call(role, "PUT", "/api/ops/cap", { mode: "off", from: "act" })).status).toBe(403);
    }
    expect((await call("admin", "GET", "/api/ops/playbooks/tires/settings")).status).toBe(200);
    expect((await call("admin", "GET", "/api/ops/playbooks/nope/settings")).status).toBe(404);
  });

  it("a playbook never saved reads watch — the switch in Shadow — under the cap, beside the global switch, and computes no evidence (D-ORC50)", async () => {
    tables.ops_playbook_settings = [{ ...row("act"), playbook_key: "*" }];
    const { status, json } = await call("admin", "GET", "/api/ops/playbooks/tires/settings");
    expect(status).toBe(200);
    expect(opsPlaybookSettingsViewSchema.parse(json)).toEqual(json);
    expect(json.settings).toMatchObject({ mode: "watch", saved: false, escalationMinutes: null });
    expect(json.switch).toEqual({ position: "shadow", raiseNeedsFreshSignIn: true });
    expect(json.orgCap).toBe("act");
    expect(json.global).toEqual({ disabled: false, reason: null });
    expect(json.playbook).toMatchObject({ key: "tires", version: 2, ceiling: "act" });
    expect(json.effective.escalation).toEqual({ rungs: playbook.escalation, source: "declared", ignored: null });
    expect(json).not.toHaveProperty("evidence");
    expect(json).not.toHaveProperty("promotion");
    expect(rec.rpcs().map((r) => r.fn)).not.toContain("ops_promotion_evidence");
    expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
  });

  it("a v1 confirm row reads as no switch position", async () => {
    tables.ops_playbook_settings = [row("confirm")];
    expect((await call("admin", "GET", "/api/ops/playbooks/tires/settings")).json.switch.position).toBeNull();
  });

  it("the owner's minutes are laid over the declared rungs, and the global switch reads off when it cannot be read", async () => {
    tables.ops_playbook_settings = [row("watch", { escalation_minutes: [10, 20] })];
    tables.ops_global_switch = { data: null, error: { message: "relation does not exist" } };
    const { json } = await call("admin", "GET", "/api/ops/playbooks/tires/settings");
    expect(json.effective.escalation.rungs).toEqual([{ afterMin: 10, toRole: "fleet_manager" }, { afterMin: 20, toRole: "admin" }]);
    expect(json.global.disabled).toBe(true);
  });
});

describe("/api/ops the switch (D-ORC50, audit 2026-12-04 B1)", () => {
  it("turning a worker on needs a fresh sign-in: without the step-up proof it is refused before anything is written", async () => {
    tables.ops_playbook_settings = [row("watch")];
    const { status, json } = await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { mode: "act", from: "watch" });
    expect([status, json.error.code]).toEqual([403, "step_up_required"]);
    expect(saves()).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("Shadow → On with a fresh sign-in is one save straight to act — no rung, no evidence, no lists, no attestation — and an audited raise", async () => {
    tables.ops_playbook_settings = [row("watch")];
    rpc.ops_save_settings = [{ mode: "act", promotion_id: PROMO, updated_at: "2026-12-04T11:00:00Z" }];
    const { status } = await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { mode: "act", from: "watch", note: "pilot week done" }, FRESH);
    expect(status).toBe(200);
    expect(saves()).toEqual([
      expect.objectContaining({
        p_org: ORG, p_playbook: "tires", p_user: USER, p_patch: { mode: "act" }, p_from_mode: "watch", p_note: "pilot week done",
        p_evidence: { playbookVersion: 2, driverFacing: true, ceiling: "act" },
      }),
    ]);
    expect(rec.rpcs().map((r) => r.fn)).not.toContain("ops_promotion_evidence");
    expect(audit).toHaveBeenCalledWith(rec.client, expect.objectContaining({ orgId: ORG, actorId: USER, action: "ops.mode.raise", entity: "ops_promotions", entityId: PROMO }));
  });

  it("Off → On skips Shadow when the owner chooses: the switch has no rungs", async () => {
    tables.ops_playbook_settings = [row("off")];
    expect((await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { mode: "act", from: "off" }, FRESH)).status).toBe(200);
    expect(saves()).toEqual([expect.objectContaining({ p_patch: { mode: "act" }, p_from_mode: "off" })]);
  });

  it("confirm is not a switch position: raising to it is refused, nothing written", async () => {
    tables.ops_playbook_settings = [row("watch")];
    const r = await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { mode: "confirm", from: "watch" }, FRESH);
    expect([r.status, r.json.error.code]).toEqual([400, "invalid_request"]);
    expect(saves()).toEqual([]);
  });

  it("the database's own refusal of a switch is an answer, not a crash", async () => {
    tables.ops_playbook_settings = [row("off")];
    rpc.ops_save_settings = { error: { code: "OP002", message: "mode moved: it is watch now, not off" } };
    expect((await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { mode: "act", from: "off" }, FRESH)).status).toBe(409);
    expect(audit).not.toHaveBeenCalled();
  });

  it("the v1 promotion route is gone", async () => {
    expect((await call("admin", "POST", "/api/ops/playbooks/tires/promote", { from: "watch" }, FRESH)).status).toBe(404);
  });
});

describe("/api/ops settings writes", () => {
  it("lowering the switch is the kill switch: no fresh sign-in, one save from the mode seen, audited as a lowering", async () => {
    tables.ops_playbook_settings = [row("confirm")];
    const down = await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { mode: "off", from: "confirm" });
    expect(down.status).toBe(200);
    expect(saves()).toEqual([expect.objectContaining({ p_patch: { mode: "off" }, p_from_mode: "confirm", p_evidence: { playbookVersion: 2, driverFacing: true, ceiling: "act" } })]);
    expect(audit).toHaveBeenCalledWith(rec.client, expect.objectContaining({ action: "ops.mode.lower", entityId: PROMO }));
  });

  it("pilot, limits and minutes go through 0701 as a patch; minutes that do not fit the ladder are refused", async () => {
    rpc.ops_save_settings = [{ mode: "watch", promotion_id: null, updated_at: "2026-12-03T11:00:00Z" }];
    const ok = await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { pilotVehicleIds: [V1], limits: { perOrgPerDay: 20 }, escalationMinutes: [15, 45] });
    expect(ok.status).toBe(200);
    expect(saves()).toEqual([expect.objectContaining({ p_patch: { pilotVehicleIds: [V1], limits: { perOrgPerDay: 20 }, escalationMinutes: [15, 45] }, p_from_mode: null, p_evidence: null })]);
    expect(audit).toHaveBeenCalledWith(rec.client, expect.objectContaining({ action: "ops.settings.change", entity: "ops_playbook_settings" }));

    const bad = await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { escalationMinutes: [15] });
    expect(bad.status).toBe(400);
    expect(saves()).toEqual([]);
    expect((await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { mode: "off" })).status).toBe(400); // no `from`
  });

  it("0701's refusals become answers: another org's vehicle is 400, a mode that moved is 409", async () => {
    rpc.ops_save_settings = { error: { code: "23503", message: "a pilot or holdout vehicle is not this organization's" } };
    expect((await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { pilotVehicleIds: [V1] })).status).toBe(400);
    rpc.ops_save_settings = { error: { code: "OP002", message: "mode moved" } };
    expect((await call("admin", "PUT", "/api/ops/cap", { mode: "off", from: "act" })).status).toBe(409);
    expect(audit).not.toHaveBeenCalled();
  });

  it("acting on every truck needs a fresh sign-in to turn on and nothing to turn off, and the view reads it back (D-ORC64)", async () => {
    rpc.ops_save_settings = [{ mode: "confirm", promotion_id: null, updated_at: "2026-12-03T11:00:00Z" }];
    const stale = await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { pilotAll: true });
    expect([stale.status, stale.json.error.code]).toEqual([403, "step_up_required"]);
    expect(saves()).toEqual([]);

    tables.ops_playbook_settings = [row("confirm", { pilot_all: true })];
    const on = await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { pilotAll: true }, FRESH);
    expect(on.status).toBe(200);
    expect(saves()).toEqual([expect.objectContaining({ p_patch: { pilotAll: true } })]);
    expect(opsPlaybookSettingsViewSchema.parse(on.json).settings.pilotAll).toBe(true);

    expect((await call("admin", "PUT", "/api/ops/playbooks/tires/settings", { pilotAll: false })).status).toBe(200);
    expect(saves()).toEqual([expect.objectContaining({ p_patch: { pilotAll: false } })]);
  });

  it("the org cap is the row `*`, written with the mode it replaces", async () => {
    rpc.ops_save_settings = [{ mode: "off", promotion_id: PROMO, updated_at: "2026-12-03T11:00:00Z" }];
    const { status, json } = await call("admin", "PUT", "/api/ops/cap", { mode: "off", from: "act", note: "storm" });
    expect([status, json]).toEqual([200, { orgCap: "off" }]);
    expect(saves()).toEqual([expect.objectContaining({ p_playbook: "*", p_patch: { mode: "off" }, p_from_mode: "act" })]);
    expect(audit).toHaveBeenCalledWith(rec.client, expect.objectContaining({ action: "ops.cap.change", entityId: PROMO }));
  });
});

describe("/api/ops/actions/:id — the desk's managers decide a held action (Q-ORC23)", () => {
  const decisions = () => rec.rpcs().filter((r) => r.fn === "ops_confirm_action").map((r) => r.args as Record<string, unknown>);
  const RUN = "00000000-0000-4000-8000-0000000000d1";
  // A seat-belt check opens SAFETY cases, so the safety desk lists them; `tires` opens maintenance cases.
  const seatbelt = definePlaybook<Record<string, never>, "not_yet">({ ...playbook, key: "seatbelt", caseCategory: "safety" });
  const held = (playbookKey: string, over: Record<string, unknown> = {}) => {
    extra = [seatbelt];
    tables.ops_actions = [{ capability_key: "messaging.message_driver", status: "pending", principal: `policy:${playbookKey}`, run_id: RUN, run_created_at: "2026-12-03T09:00:00Z", ...over }];
    tables.ops_playbook_runs = [{ playbook_key: playbookKey }];
    rpc.ops_confirm_action = [{ action_status: "pending", run_state: "scheduled", approvals: 1 }];
  };
  const claim = (c: Record<string, string>) => ({ "x-sections": JSON.stringify(c) });

  it("a safety manager confirms a held action on the safety desk", async () => {
    held("seatbelt");
    const { status, json } = await call("safety_manager", "POST", `/api/ops/actions/${ACTION}/confirm`, { note: "go" });
    expect(status).toBe(200);
    expect(opsActionDecisionResultSchema.parse(json)).toEqual({ actionStatus: "pending", runState: "scheduled", approvals: 1, approvalsNeeded: 1 });
    expect(decisions()).toEqual([{ p_org: ORG, p_action: ACTION, p_user: USER, p_decision: "confirm", p_approvals_needed: 1, p_note: "go" }]);
    expect(audit).toHaveBeenCalledWith(rec.client, expect.objectContaining({
      action: "ops.action.confirm", entity: "ops_action", entityId: ACTION, actorId: USER, meta: expect.objectContaining({ playbook: "seatbelt", section: "safety" }),
    }));
    // The run is read in this org, by its id and month, so another carrier's run never names the desk.
    expect(rec.forTable("ops_playbook_runs")[0]!.ops).toEqual(expect.arrayContaining([
      { method: "eq", args: ["org_id", ORG] }, { method: "eq", args: ["id", RUN] }, { method: "eq", args: ["created_at", "2026-12-03T09:00:00Z"] },
    ]));
    expectOrgScoped(rec, ORG);
  });

  it("a safety manager is refused a held action on the maintenance desk", async () => {
    held("tires");
    expect((await call("safety_manager", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(403);
    expect((await call("safety_manager", "POST", `/api/ops/actions/${ACTION}/reject`, {})).status).toBe(403);
    expect(decisions()).toEqual([]);
    // The maintenance desk's own people decide it: a technician manages maintenance.
    expect((await call("technician", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(200);
    expectOrgScoped(rec, ORG);
  });

  it("a technician without manage on the safety section is refused a safety-desk action", async () => {
    held("seatbelt");
    expect((await call("technician", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(403);
    // The capability's own section no longer decides it: a dispatcher held messaging's `sectionRequired`.
    expect((await call("dispatcher", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(403);
    expect((await call("auditor", "POST", `/api/ops/actions/${ACTION}/reject`, {})).status).toBe(403);
    expect(decisions()).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
    // Admins hold every section.
    expect((await call("admin", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(200);
  });

  it("the member's own section claim decides, as everywhere else: granted manage they confirm, lowered to view they cannot", async () => {
    held("seatbelt");
    expect((await call("technician", "POST", `/api/ops/actions/${ACTION}/confirm`, {}, claim({ safety: "manage" }))).status).toBe(200);
    expect((await call("safety_manager", "POST", `/api/ops/actions/${ACTION}/confirm`, {}, claim({ safety: "view" }))).status).toBe(403);
  });

  it("nobody decides an action prepared in their own name, not even an admin", async () => {
    held("seatbelt", { principal: `user:${USER}` });
    expect((await call("admin", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(403);
    expect((await call("safety_manager", "POST", `/api/ops/actions/${ACTION}/reject`, {})).status).toBe(403);
    expect(decisions()).toEqual([]);
  });

  it("a second-approver action asks 0701 for two people; a reject is the same door", async () => {
    held("tires", { capability_key: "efs.card_lock" });
    rpc.ops_confirm_action = [{ action_status: "pending", run_state: "awaiting_confirm", approvals: 1 }];
    const first = await call("fleet_manager", "POST", `/api/ops/actions/${ACTION}/confirm`, {});
    expect(first.json).toEqual({ actionStatus: "pending", runState: "awaiting_confirm", approvals: 1, approvalsNeeded: 2 });
    expect(decisions()[0]).toMatchObject({ p_approvals_needed: 2 });

    rpc.ops_confirm_action = [{ action_status: "failed", run_state: "cancelled", approvals: 0 }];
    const no = await call("fleet_manager", "POST", `/api/ops/actions/${ACTION}/reject`, {});
    expect(no.json).toMatchObject({ actionStatus: "failed", runState: "cancelled" });
    expect(decisions()[0]).toMatchObject({ p_decision: "reject" });
  });

  it("an action that is not the org's is 404; one already decided is 409; an unknown capability or an unloaded playbook is nobody's to decide", async () => {
    expect((await call("admin", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(404);
    expect((await call("admin", "POST", `/api/ops/actions/not-a-uuid/confirm`, {})).status).toBe(404);

    held("tires");
    rpc.ops_confirm_action = { error: { code: "OP002", message: "action was already decided" } };
    expect((await call("admin", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(409);
    expect(audit).not.toHaveBeenCalled();

    // Unregistered for real: no module declares this key. (It was `fleetpal.open_work_order` until RW-F1 registered
    // that one; its refusal is now the record-approval rule below, D-RW41.)
    held("tires", { capability_key: "nowhere.never_declared" });
    expect((await call("admin", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(409);

    held("gone");
    expect((await call("admin", "POST", `/api/ops/actions/${ACTION}/confirm`, {})).status).toBe(409);
  });

  it("an action whose person approves its record is never decided on the desk: confirm and reject are 409 and name the page it is approved on, for the admin too (D-RW41)", async () => {
    held("tires", { capability_key: RECORD_APPROVED });
    for (const role of ["admin", "fleet_manager"] as const) {
      for (const decision of ["confirm", "reject"]) {
        const res = await call(role, "POST", `/api/ops/actions/${ACTION}/${decision}`, {});
        expect(res.status).toBe(409);
        expect(res.json.error.message).toBe("This is approved on Shop › Open work orders, not here.");
      }
    }
    expect(decisions()).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("a safety manager who may confirm cannot switch a check on, change the pilot or holdout lists or limits, or move the kill switch (Q-ORC23)", async () => {
    held("seatbelt");
    tables.ops_playbook_settings = [row("watch", { playbook_key: "seatbelt" })];
    const sm = (method: string, path: string, body?: unknown) => call("safety_manager", method, path, body, FRESH);
    expect((await sm("PUT", "/api/ops/playbooks/seatbelt/settings", { mode: "act", from: "watch" })).status).toBe(403);
    expect((await sm("PUT", "/api/ops/playbooks/seatbelt/settings", { pilotVehicleIds: [V1] })).status).toBe(403);
    expect((await sm("PUT", "/api/ops/playbooks/seatbelt/settings", { holdoutVehicleIds: [V2] })).status).toBe(403);
    expect((await sm("PUT", "/api/ops/playbooks/seatbelt/settings", { limits: { perOrgPerDay: 5 } })).status).toBe(403);
    expect((await sm("PUT", "/api/ops/playbooks/seatbelt/settings", { mode: "off", from: "watch" })).status).toBe(403);
    expect((await sm("PUT", "/api/ops/cap", { mode: "off", from: "act" })).status).toBe(403);
    expect(saves()).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });
});
