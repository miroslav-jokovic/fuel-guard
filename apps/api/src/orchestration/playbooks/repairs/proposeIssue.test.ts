import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, proposeBreakdownIssueAction, REPAIRS_CASE_NOT_FOUND, REPAIRS_HAND_OFF_STEP, repairsPlaybook, repairsWorkerCard, type RepairsFacts, type RepairsRunFacts } from "@silvicom/shared";
import type { OpsRunRow } from "../../../modules/ops/index.js";
import { createSupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { proposeBreakdownIssueExecutor, REPAIRS_PROPOSE_STEP, repairsProposeIssueTool } from "./proposeIssue.js";

// RW-R3b: on can_wait the worker proposes the FleetPal issue a person approves — naming ONLY a component FleetPal
// listed for this case this turn; anything else is a hand-off to a person, never a guessed component.
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const CASE = "33333333-4444-4555-8666-777777777777";
const RUN = "44444444-5555-4666-8777-888888888888";
const run = { id: RUN, org_id: ORG, subject_id: CASE } as OpsRunRow;
const research = (components: RepairsFacts["components"]): RepairsFacts => ({
  gatheredAt: "2026-12-10T12:00:00.000Z", unit: { kind: "truck", id: "veh-1", unitNumber: "101", driverId: null }, codes: [],
  position: { unknownWhy: "x" }, hos: { unknownWhy: "x" }, load: { unknownWhy: "x" }, shop: { unknownWhy: "x" }, repairs: { unknownWhy: "x" }, components,
});
const facts = (components: RepairsFacts["components"], version: number | null = 4): RepairsRunFacts => ({
  case: { ...REPAIRS_CASE_NOT_FOUND, found: true, status: "open", unitKind: "truck", version },
  desk: { kind: "truck", samsaraId: "sam-1", name: "Truck 101" },
  research: research(components),
});
const offered = { searched: ["air leak"], choices: [{ id: "c-1", code: "013-001-001", description: "Air brake hose" }] };
const input = { name: "Air leak at the rear gladhands", description: "Driver hears it when parked; brakes hold.", priority: "MEDIUM", component: "c-1" };

describe("roadrepair.propose_issue — the worker's can_wait proposal (RW-R3b)", () => {
  it("is declared reversible, needs no approval of its own, and is on the playbook and the card", () => {
    expect(ACTION_REGISTRY[proposeBreakdownIssueAction.key]).toMatchObject({ risk: "reversible", approval: "none" });
    expect(repairsPlaybook.actions).toContain(proposeBreakdownIssueAction.key);
    expect(repairsWorkerCard.tools.action).toContain(proposeBreakdownIssueAction.key);
  });

  it("plans the proposal with the case's version, the run, and the exact words — the model names no case or run", () => {
    const p = repairsProposeIssueTool.plan(input, facts(offered), run);
    expect(p).toEqual({
      stepKey: REPAIRS_PROPOSE_STEP, capability: proposeBreakdownIssueAction.key, driverId: null,
      request: { breakdownId: CASE, version: 4, runId: RUN, ...input },
    });
    expect(proposeBreakdownIssueAction.input.safeParse(p.request).success).toBe(true);
    expect(repairsProposeIssueTool.input.safeParse({ ...input, breakdownId: "other" }).success).toBe(false);
  });

  it("⚠ a component FleetPal did not list this turn is a hand-off to a person, never a proposal", () => {
    expect(repairsProposeIssueTool.plan({ ...input, component: "c-made-up" }, facts(offered), run).stepKey).toBe(REPAIRS_HAND_OFF_STEP);
    expect(repairsProposeIssueTool.plan(input, facts({ searched: ["air leak"], choices: [] }), run).stepKey).toBe(REPAIRS_HAND_OFF_STEP);
    expect(repairsProposeIssueTool.plan(input, facts({ unknownWhy: "FleetPal could not be reached" }), run).stepKey).toBe(REPAIRS_HAND_OFF_STEP);
    expect(repairsProposeIssueTool.plan(input, facts(undefined), run).stepKey).toBe(REPAIRS_HAND_OFF_STEP);
  });

  it("⚠ no case version to lock at is a hand-off too", () => {
    expect(repairsProposeIssueTool.plan(input, facts(offered, null), run).stepKey).toBe(REPAIRS_HAND_OFF_STEP);
  });
});

describe("proposeBreakdownIssueExecutor (RW-R3b)", () => {
  const request = { breakdownId: CASE, version: 4, runId: RUN, ...input };

  it("writes through 0753's door as policy:repairs for the run, at the version", async () => {
    const rec = createSupabaseRecorder({ rpc: { propose_breakdown_issue: { id: CASE, status: "open", version: 5 } } });
    const out = await proposeBreakdownIssueExecutor(rec.client).execute({ orgId: ORG, request } as never);
    expect(out).toEqual({ kind: "succeeded", result: { breakdownId: CASE, version: 5 } });
    expect(rec.rpcs()).toEqual([{ fn: "propose_breakdown_issue", args: {
      p_org: ORG, p_policy: "policy:repairs", p_run: RUN, p_id: CASE, p_version: 4,
      p_issue: { name: input.name, description: input.description, priority: "MEDIUM", component: "c-1" },
    } }]);
  });

  it("⚠ a refusal (the case moved on: BD002) is a failure that wrote nothing; a fault is unknown, never repeated", async () => {
    const refused = createSupabaseRecorder({ rpc: { propose_breakdown_issue: { error: { code: "BD002", message: "conflict" } } } });
    expect(await proposeBreakdownIssueExecutor(refused.client).execute({ orgId: ORG, request } as never)).toMatchObject({ kind: "failed", error: expect.stringContaining("conflict") });
    const fault = createSupabaseRecorder({ rpc: { propose_breakdown_issue: { error: { code: "57014", message: "statement timeout" } } } });
    expect(await proposeBreakdownIssueExecutor(fault.client).execute({ orgId: ORG, request } as never)).toMatchObject({ kind: "unknown" });
  });

  it("an input off the contract is refused before any write", async () => {
    const rec = createSupabaseRecorder({ rpc: {} });
    expect(await proposeBreakdownIssueExecutor(rec.client).execute({ orgId: ORG, request: { ...request, name: "N".repeat(151) } } as never)).toMatchObject({ kind: "failed" });
    expect(rec.rpcs()).toEqual([]);
  });
});
