// RW-R3b (REPAIR-WORKER-PLAN D-RW55, D-RW60; MAIN's board orders-v 7, 2026-12-10): on `can_wait`, the road worker
// proposes the FleetPal issue a person then approves on the office's screen. Two halves, both here:
//   • the worker's ACTION TOOL — what the model fills in, and how it becomes the runner's planned action;
//   • the EXECUTOR the runner calls under `roadrepair.propose_issue` (MAIN registers it in `opsExecutors`).
//
// ── NEVER A GUESSED COMPONENT ────────────────────────────────────────────────────────────────────────────────
// 0753 requires a VMRS component. The model may name ONLY an id FleetPal itself returned for this case this turn
// (`research.components`, searched live with the case's own words through lane F's `readComponentSearch`). Any other
// id — or none found — plans the hand-off to a person instead: the case lands on the maintenance desk, and a person
// picks the component. A wrong component on a "can wait" record is a wrong shop record; a missing one is a person's
// two minutes.
//
// ── WATCH NEVER PROPOSES ────────────────────────────────────────────────────────────────────────────────────
// Nothing here reads a mode: the runner reads it before every action (ORC-K3), and Watch records `would_act` without
// calling the executor. `reversible`: the proposal is an event on our own case; nothing leaves 360 until a person
// approves (0753) and lane F's `fleetpal.create_issue` writes it.
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { FLEETPAL_ISSUE_PRIORITIES, proposeBreakdownIssueAction, REPAIRS_POLICY, type RepairsRunFacts } from "@silvicom/shared";
import type { OpsActionExecutor, OpsPlannedAction, OpsRunRow, OpsWorkerActionTool } from "../../../modules/ops/index.js";
import { isBreakdownFailure, proposeBreakdownIssue } from "../../../modules/roadrepair/index.js";
import { repairsHandOff } from "./runtime.js";

export const REPAIRS_PROPOSE_STEP = "w_propose_issue";

/** The component ids FleetPal returned for this case this turn — the only ones a proposal may name. */
export function offeredComponents(f: RepairsRunFacts): ReadonlySet<string> {
  const c = f.research?.components;
  return new Set(c && !("unknownWhy" in c) ? c.choices.map((x) => x.id) : []);
}

export const repairsProposeIssueTool: OpsWorkerActionTool<RepairsRunFacts> = {
  key: proposeBreakdownIssueAction.key,
  description:
    "Only when you decide \"can wait\": propose the FleetPal issue a person approves before anything reaches FleetPal. `name` (1–150 characters) and `description` (up to 1000) are exactly what FleetPal will show — plain words about the problem, no figures you did not read. `priority` is FleetPal's: CRITICAL, HIGH, MEDIUM or LOW. `component` MUST be one of the ids the fleetpal_components tool listed; if none fits, do not call this — hand the case to a person instead. Once per turn, before you decide.",
  input: z
    .object({
      name: z.string().min(1).max(150),
      description: z.string().max(1000),
      priority: z.enum(FLEETPAL_ISSUE_PRIORITIES),
      component: z.string().min(1).max(64),
    })
    .strict() as z.ZodType<Record<string, unknown>>,
  plan(input, f: RepairsRunFacts, run: OpsRunRow): OpsPlannedAction {
    // A component FleetPal did not offer this turn, or a case without a version or id: a person decides (header).
    const version = f.case.version ?? null;
    if (!offeredComponents(f).has(String(input.component)) || version === null || !run.subject_id) return repairsHandOff(f, run);
    return {
      stepKey: REPAIRS_PROPOSE_STEP,
      capability: proposeBreakdownIssueAction.key,
      request: {
        breakdownId: run.subject_id, version, runId: run.id,
        name: String(input.name), description: String(input.description), priority: input.priority, component: String(input.component),
      },
      // Nobody is messaged: the proposal is office work, judged on the run's own vehicle like the hand-off.
      driverId: null,
    };
  },
};

/** The executor the runner registers under `roadrepair.propose_issue` (MAIN's line in `opsRegistry.ts`). */
export function proposeBreakdownIssueExecutor(admin: SupabaseClient): OpsActionExecutor {
  const KEY = proposeBreakdownIssueAction.key;
  return {
    async execute({ orgId, request }) {
      const parsed = proposeBreakdownIssueAction.input.safeParse(request);
      if (!parsed.success) return { kind: "failed", error: `${KEY}: ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}` };
      const { breakdownId, version, runId, ...issue } = parsed.data;
      let out: Awaited<ReturnType<typeof proposeBreakdownIssue>>;
      try {
        out = await proposeBreakdownIssue(admin, orgId, REPAIRS_POLICY, runId, breakdownId, version, issue);
      } catch (e) {
        // The event may have landed before the error: `unknown` is recorded unverified and never repeated (D-ORC15).
        // A repeat would be refused anyway (0753: one proposal per case, BD003).
        return { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
      }
      // A refusal — the case moved on since the run read it (BD002), already proposed or no longer open (BD003), a
      // bad value (BD004) — wrote nothing, and the same input is refused again.
      if (isBreakdownFailure(out)) return { kind: "failed", error: `${KEY}: ${out.code}: ${out.message}` };
      return { kind: "succeeded", result: { breakdownId: out.id, version: out.version } };
    },
  };
}
