import { beforeEach, describe, expect, it, vi } from "vitest";
import express, { type NextFunction, type Request, type Response } from "express";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { definePlaybook, opsReviewResultSchema, opsReviewSampleSchema, type UserRole } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../testing/httpServer.js";

/**
 * `/api/ops/reviews` (ORC-K5, D-ORC31) through the shipped gates — only `requireAuth` is replaced. The promises:
 * the reviewers are DERIVED, the managers of the section that owns the playbook's case category, and a category
 * no section owns has no reviewer; the sample is the seeded draw of one carrier day, the same for everyone; a
 * verdict is one 0703 call plus an audit row, and 0703's refusals (a self-approval, a harm on a hold) are answers.
 */
const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000031";
const RUN = "00000000-0000-4000-8000-0000000000d1";
const ACTION = "00000000-0000-4000-8000-0000000000c1";
const REVIEW = "00000000-0000-4000-8000-0000000000f1";
const RUN_AT = "2026-12-02T15:00:00.000Z";
const ZONE = "America/Chicago";

let rec: SupabaseRecorder;
let steps: (q: RecordedQuery) => unknown[] = () => [];
let tables: Record<string, unknown> = {};
let rpc: Record<string, unknown> = {};
const audit = vi.hoisted(() => vi.fn(async () => true));

vi.mock("../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => rec.client }));
vi.mock("../../lib/appLocals.js", () => ({ getAppLocals: () => ({ env: {} }) }));
vi.mock("../../lib/audit.js", () => ({ writeAudit: audit }));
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

const { opsRouter } = await import("./routes.js");

const declare = (key: string, caseCategory: "maintenance" | "route") =>
  definePlaybook<Record<string, never>, "not_yet">({
    key,
    label: `The ${key} check`,
    version: 1,
    signals: ["samsara_readings"],
    facts: [],
    holdReasons: ["not_yet"],
    holdLabels: { not_yet: "Too early to say" },
    gate: () => ({ act: true }),
    actions: ["messaging.message_driver"],
    recheckAfterMin: 15,
    maxAttempts: 2,
    escalation: [{ afterMin: 30, toRole: "fleet_manager" }],
    caseCategory,
    severityOf: () => "normal",
    weeklyReport: { metrics: [] },
    limits: { perDriverPerDay: 3, perOrgPerDay: 100 },
  });
const tires = declare("tires", "maintenance");
const detour = declare("detour", "route");

const has = (q: RecordedQuery, col: string, val: unknown) => q.filters().some((f) => f.col === col && f.val === val);
const actStep = { run_id: RUN, run_created_at: RUN_AT, step_key: "first", attempt: 1, playbook_version: 1 };

beforeEach(() => {
  audit.mockClear();
  steps = () => [];
  tables = { ops_reviews: [], ops_action_events: [] };
  rpc = { ops_record_review: [{ review_id: REVIEW, demoted: false }], ops_record_review_sample: 1 };
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a test reads the JSON answer by field; the schemas are asserted separately
async function call(role: UserRole, method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  rec = createSupabaseRecorder({ tables: { ...tables, ops_playbook_steps: (q: RecordedQuery) => steps(q) } as never, rpc: (fn) => rpc[fn] });
  const app = express();
  app.use(express.json());
  app.use("/api/ops", opsRouter({ contracts: () => [tires, detour], timezone: async () => ZONE }));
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

describe("who reviews (D-ORC31: derived from the case category's section)", () => {
  it("the managers of the section owning the case category review it: maintenance's managers may, a dispatcher and an auditor may not", async () => {
    for (const role of ["admin", "fleet_manager", "technician"] as UserRole[]) expect((await call(role, "GET", "/api/ops/reviews/sample?playbook=tires")).status).toBe(200);
    for (const role of ["dispatcher", "auditor", "safety_manager", "driver"] as UserRole[]) {
      expect((await call(role, "GET", "/api/ops/reviews/sample?playbook=tires")).status).toBe(403);
      expect((await call(role, "POST", "/api/ops/reviews", { playbook: "tires", runId: RUN, runCreatedAt: RUN_AT, stepKey: "first", attempt: 1, verdict: "real" })).status).toBe(403);
    }
    expect(rec.rpcs()).toEqual([]);
  });

  it("every category's reviewer is the section lane C's map gives it: a route check is dispatch's, not maintenance's", async () => {
    expect((await call("dispatcher", "GET", "/api/ops/reviews/sample?playbook=detour")).status).toBe(200);
    expect((await call("technician", "GET", "/api/ops/reviews/sample?playbook=detour")).status).toBe(403);
    expect((await call("admin", "GET", "/api/ops/reviews/sample?playbook=nope")).status).toBe(404);
    expect((await call("admin", "GET", "/api/ops/reviews/sample")).status).toBe(404);
  });
});

describe("GET /api/ops/reviews/sample", () => {
  it("is the seeded draw of one carrier day, with the facts, the caller's own verdict, whether they approved it, and the playbook's words for its holds", async () => {
    const hold = { ...actStep, step_key: "verify", attempt: 2 };
    steps = (q) => {
      if (has(q, "kind", "act")) return [actStep];
      if (has(q, "step_key", "verify")) return [hold];
      if (has(q, "hold_reason", "harmful_send")) return [];
      return [
        { run_id: RUN, step_key: "first", attempt: 1, outcome: "acted", hold_reason: null, created_at: "2026-12-02T15:01:00Z", detail: { playbook: "tires", facts: { idleMin: 42 } }, action_id: ACTION },
        { run_id: RUN, step_key: "verify", attempt: 2, outcome: "held", hold_reason: "not_yet", created_at: "2026-12-02T15:20:00Z", detail: { playbook: "tires", factsOmittedBytes: 5000 }, action_id: null },
      ];
    };
    tables.ops_reviews = [{ run_id: RUN, step_key: "first", attempt: 1, reviewer: USER, verdict: "not_real" }, { run_id: RUN, step_key: "first", attempt: 1, reviewer: USER, verdict: "real" }];
    tables.ops_action_events = [{ action_id: ACTION }];
    const { status, json } = await call("fleet_manager", "GET", "/api/ops/reviews/sample?playbook=tires&day=2026-12-02");
    expect(status).toBe(200);
    expect(opsReviewSampleSchema.parse(json)).toEqual(json);
    expect(json).toMatchObject({ playbook: "tires", day: "2026-12-02", seed: `${ORG}|tires|2026-12-02`, section: "maintenance", holdLabels: { not_yet: "Too early to say" }, truncated: false });
    expect(json.items).toEqual([
      expect.objectContaining({ stepKey: "first", decision: "act", why: "sampled", outcome: "acted", facts: { idleMin: 42 }, factsOmittedBytes: null, myVerdict: "real", reviewers: 1, ownApproval: true }),
      expect.objectContaining({ stepKey: "verify", decision: "hold", why: "sampled", holdReason: "not_yet", facts: null, factsOmittedBytes: 5000, myVerdict: null, reviewers: 0, ownApproval: false }),
    ]);
    // The carrier's day: Chicago's 2 December is 06:00 UTC to 06:00 UTC.
    const act = rec.forTable("ops_playbook_steps").find((q) => has(q, "kind", "act"))!;
    expect(act.ops).toEqual(expect.arrayContaining([
      { method: "gte", args: ["created_at", "2026-12-02T06:00:00.000Z"] },
      { method: "lt", args: ["created_at", "2026-12-03T06:00:00.000Z"] },
      { method: "eq", args: ["detail->>playbook", "tires"] },
      // A confirmed action's own `acted` step is the decision's execution, never a second candidate (D-ORC39).
      { method: "is", args: ["detail->>approvedBy", null] },
    ]));
  });

  it("every read of the sample names its org", async () => {
    steps = (q) => (has(q, "kind", "act") ? [actStep] : q.filters().some((f) => f.col === "run_id") ? [{ ...actStep, outcome: "acted", hold_reason: null, created_at: RUN_AT, detail: {}, action_id: ACTION }] : []);
    await call("admin", "GET", "/api/ops/reviews/sample?playbook=tires&day=2026-12-02");
    expect(rec.forTable("ops_action_events")).toHaveLength(1);
    expectOrgScoped(rec, ORG);
  });

  it("a flagged send is always in the sample, and a day in the future or not a date is refused", async () => {
    const detail = { ...actStep, outcome: "acted", hold_reason: null, created_at: RUN_AT, detail: { facts: {} }, action_id: ACTION };
    steps = (q) =>
      has(q, "kind", "act") ? [actStep]
        : has(q, "hold_reason", "harmful_send") ? [{ ...actStep, step_key: "harm_first" }]
          : q.filters().some((f) => f.col === "run_id") ? [detail] : [];
    const { json } = await call("admin", "GET", "/api/ops/reviews/sample?playbook=tires&day=2026-12-02");
    expect(json.items).toEqual([expect.objectContaining({ stepKey: "first", why: "harm_flagged" })]);
    expect((await call("admin", "GET", "/api/ops/reviews/sample?playbook=tires&day=2999-01-01")).status).toBe(400);
    // Today is not over: its decisions are still arriving, so its draw would move after it was recorded.
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE }).format(new Date());
    expect((await call("admin", "GET", `/api/ops/reviews/sample?playbook=tires&day=${today}`)).status).toBe(400);
    expect(rec.rpcs()).toEqual([]);
    expect((await call("admin", "GET", "/api/ops/reviews/sample?playbook=tires&day=yesterday")).status).toBe(400);
  });

  it("records the day's draw, exactly what the shared sampler chose, so only those decisions can be graded (0707, audit 2026-12-03 defect 2)", async () => {
    const hold = { ...actStep, step_key: "verify", attempt: 2 };
    steps = (q) => (has(q, "kind", "act") ? [actStep] : has(q, "step_key", "verify") ? [hold] : []);
    const { json } = await call("fleet_manager", "GET", "/api/ops/reviews/sample?playbook=tires&day=2026-12-02");
    expect(rec.rpcs()).toEqual([{ fn: "ops_record_review_sample", args: {
      p_org: ORG, p_playbook: "tires", p_day: "2026-12-02", p_seed: json.seed,
      p_items: [
        { runId: RUN, runCreatedAt: RUN_AT, stepKey: "first", attempt: 1, version: 1, why: "sampled" },
        { runId: RUN, runCreatedAt: RUN_AT, stepKey: "verify", attempt: 2, version: 1, why: "sampled" },
      ],
    } }]);
    // A day with nothing to review records nothing.
    steps = () => [];
    await call("fleet_manager", "GET", "/api/ops/reviews/sample?playbook=tires&day=2026-12-01");
    expect(rec.rpcs()).toEqual([]);
  });
});

describe("POST /api/ops/reviews", () => {
  const verdict = { playbook: "tires", runId: RUN, runCreatedAt: RUN_AT, stepKey: "first", attempt: 1, verdict: "real", harmKind: "wrong_content", note: "said the wrong truck" };

  it("one verdict is one 0703 call and an audit row; a harmful one says it tripped the breaker", async () => {
    rpc.ops_record_review = [{ review_id: REVIEW, demoted: true }];
    const { status, json } = await call("fleet_manager", "POST", "/api/ops/reviews", verdict);
    expect(status).toBe(200);
    expect(opsReviewResultSchema.parse(json)).toEqual({ reviewId: REVIEW, demoted: true });
    expect(rec.rpcs()).toEqual([{ fn: "ops_record_review", args: {
      p_org: ORG, p_user: USER, p_playbook: "tires", p_run: RUN, p_run_created_at: RUN_AT, p_step_key: "first", p_attempt: 1, p_verdict: "real", p_harm_kind: "wrong_content", p_note: "said the wrong truck",
    } }]);
    expect(audit).toHaveBeenCalledWith(rec.client, expect.objectContaining({ orgId: ORG, actorId: USER, action: "ops.review.record", entity: "ops_reviews", entityId: REVIEW, meta: expect.objectContaining({ demoted: true }) }));
  });

  it("0703's refusals are answers: grading your own approval is 403, a harm on a hold is 400, a decision that is not there is 404", async () => {
    rpc.ops_record_review = { error: { code: "42501", message: "nobody grades an action they approved" } };
    expect((await call("admin", "POST", "/api/ops/reviews", verdict)).status).toBe(403);
    rpc.ops_record_review = { error: { code: "22023", message: "only a send can be harmful" } };
    expect((await call("admin", "POST", "/api/ops/reviews", verdict)).status).toBe(400);
    rpc.ops_record_review = { error: { code: "P0002", message: "not found" } };
    expect((await call("admin", "POST", "/api/ops/reviews", verdict)).status).toBe(404);
    expect(audit).not.toHaveBeenCalled();
    expect((await call("admin", "POST", "/api/ops/reviews", { ...verdict, verdict: "maybe" })).status).toBe(400);
  });
});
