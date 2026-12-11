// The AI worker's turn inside the runner (OPERATIONS-ORCHESTRATOR-PLAN v2 ORC-W1; D-ORC47, D-ORC54, D-ORC62,
// D-ORC66–D-ORC70, D-ORC77a).
//
// The runner calls this only where the deterministic rails did not hold (D-ORC68): switches on, breaker closed,
// facts fresh, problem still there, the gate says act, nothing suppressed. So a held run never wakes the model.
// Here: budget → one bounded tool loop (`lib/toolTurn.ts`) → `decide` → the run settles; or, when a turn cannot run
// or finish, a `fallback` step and the card's code rule (`plan`) decides instead (D-ORC54).
//
// ── WHAT IS WRITTEN, AND UNDER WHICH KEY ────────────────────────────────────────────────────────────────────────
// Every step of a turn is keyed by the CLAIM (`attempt`, as the runner's verify step is): each wake is its own turn
// on the record, a re-claim after a crash included. Every ACTION is keyed by the CYCLE (`actOne`, D-ORC14), so a
// turn replayed after a crash asks the model again but repeats no send: `actOne` finds its own step and resumes.
//   `turn_<n>`  — one per model round, its usage on `ai` (D-ORC67), written before any of the round's tools run
//   `tool_<n>`  — one per tool the model called; a harness refusal is `held` with the check as its reason (D-ORC51)
//   `decide`    — how the turn ended; `escalate` beside it when a person is asked
//   `fallback`  — why the code rule decided instead
// `turn` steps are written through 0715 `ops_record_turn` (store.ts), which also adds the turn's tokens to
// `org_usage_month`, once per step key.
import {
  ACTION_REGISTRY,
  OPS_AI_DAILY_BUDGET_MICRO_USD,
  OPS_DECIDE_OUTCOMES,
  OPS_WORKER_ESCALATED,
  opsDecideSchema,
  opsDecideWireSchema,
  policyPrincipal,
  type ModelPrice,
  type OpsDecide,
  type OpsFact,
  type OpsStepKind,
  type OpsStepOutcome,
  type OpsTurnFailure,
} from "@silvicom/shared";
import { runToolTurn, strictToolSchema, type TurnClient, type TurnRoundAi, type TurnTool } from "../../../lib/toolTurn.js";
import type { ActResult, OpsRunnerDeps, OpsRunVerdict } from "../runner.js";
import type { OpsFactsRead, OpsPlannedAction, PlaybookRuntime } from "../runtime.js";
import type { OpsRunRow, OpsSettle } from "../store.js";
import { checkAction, type HarnessContext } from "./harness.js";
import { budgetPct, writeTurnMetric } from "./turnMetric.js";

/** What production hands the runner for turns (orchestration/ wires it). Absent client = every turn falls back. */
export interface OpsTurnDeps {
  client: TurnClient | null;
  model: string;
  prices: Readonly<Record<string, ModelPrice>>;
  /** The org's daily AI ceiling; `OPS_AI_DAILY_BUDGET_MICRO_USD` when unset (D-ORC53). */
  dailyBudgetMicroUsd?: number;
  /** The turn's wall-clock budget; `OPS_TURN_DEADLINE_MS` when unset. */
  deadlineMs?: number;
}

/**
 * Two minutes for a whole turn, retries included (audit 2026-12-04, should-fix "lease vs an AI tick"): with the tick's
 * own budget (`OPS_TICK_BUDGET_MS`, half the 300 s lease) a run started last in a tick still settles inside its lease,
 * so no second runner can claim it mid-turn. Past it the turn fails `deadline` and the code rule decides (D-ORC54).
 */
export const OPS_TURN_DEADLINE_MS = 120_000;

export type TurnOutcome = { kind: "settled"; verdict: OpsRunVerdict; settle: OpsSettle; cancel?: string | null } | { kind: "fallback"; reason: OpsTurnFailure };

export interface TurnInput {
  run: OpsRunRow;
  pb: PlaybookRuntime<unknown>;
  cycle: number;
  attempt: number;
  read: OpsFactsRead<unknown>;
  /** The code rule's plan for this cycle: the subject it reaches, and what runs if the turn cannot. */
  codePlan: readonly OpsPlannedAction[];
  now: Date;
  /** The runner's one action path for THIS cycle's facts (`actOne`, D-ORC62). */
  act(a: OpsPlannedAction): Promise<ActResult>;
}

const DECIDE = "decide";
/** Anthropic tool names allow no dots: `messaging.notify_driver` is shown as `messaging_notify_driver`. */
const toolName = (key: string) => key.replace(/\./g, "_");
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
const minutesFrom = (now: Date, min: number) => new Date(now.getTime() + min * 60_000).toISOString();

export async function runTurn(d: OpsRunnerDeps, x: TurnInput): Promise<TurnOutcome> {
  const { run, pb } = x;
  const w = pb.worker!;
  const c = pb.contract;
  const card = w.card;
  const principal = policyPrincipal(c.key);
  let toolSeq = 0;
  const rec = (stepKey: string, kind: OpsStepKind, outcome: OpsStepOutcome, extra: { holdReason?: string; detail?: Record<string, unknown>; ai?: TurnRoundAi } = {}) =>
    d.store.recordStep({ orgId: run.org_id, run, stepKey, attempt: x.attempt, kind, outcome, principal, holdReason: extra.holdReason ?? null, ai: extra.ai ?? null, detail: { playbook: c.key, ...extra.detail } });
  const fallback = async (reason: OpsTurnFailure, acted: boolean, detail?: string): Promise<TurnOutcome> => {
    await rec("fallback", "fallback", "done", { detail: { reason, ...(detail ? { why: detail.slice(0, 300) } : {}), acted } });
    if (!acted) return { kind: "fallback", reason };
    // The turn already acted: the code rule would act again under its own key. Wait the card's shortest recheck.
    return waitAfterAct(card.recheckMin.min);
  };
  const waitAfterAct = async (min: number): Promise<TurnOutcome> => {
    const dueAt = minutesFrom(x.now, min);
    await d.store.recordStep({ orgId: run.org_id, run, stepKey: "wait", attempt: x.cycle, kind: "wait", outcome: "done", principal, detail: { playbook: c.key, dueAt } });
    return { kind: "settled", verdict: "waiting", settle: { event: "wait", dueAt } };
  };

  const turnDeps = d.turn;
  // O1: the line a turn that never reached the model writes, so the fallback rate counts it (turnMetric.ts).
  const unasked = (reason: OpsTurnFailure, pct: number) =>
    writeTurnMetric({ opsMetric: "turn", turns: 1, orgId: run.org_id, playbook: c.key, runId: run.id, model: turnDeps?.model ?? "none", rounds: 0, toolCalls: 0, inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, costMicroUsd: 0, latencyMs: 0, stopReason: null, fallback: 1, modelFallback: 0, budgetUsedPct: pct, toolErrors: 0, result: `failed:${reason}` });
  if (!turnDeps?.client) {
    unasked("no_api_key", 0);
    return fallback("no_api_key", false);
  }
  const ceiling = turnDeps.dailyBudgetMicroUsd ?? OPS_AI_DAILY_BUDGET_MICRO_USD;
  const spent = await d.store.turnCostSince(run.org_id, await d.dayStart(run.org_id, x.now));
  if (spent >= ceiling) {
    unasked("budget", budgetPct(spent, ceiling));
    return fallback("budget", false);
  }

  // D-ORC69 across wakes (ORC-W2): when the run last acted, before this turn. A turn an answer woke can come minutes
  // after that act, so a fact read in this turn may still have been OBSERVED before it (wakes.ts).
  const priorActAt = await d.store.lastActAt(run.org_id, run);
  const priorActMs = priorActAt === null ? Number.NEGATIVE_INFINITY : Date.parse(priorActAt);

  // The worker's own facts, once per turn (`OpsWorkerRuntime.prepare`): past the budget, so a turn that cannot run
  // reads nothing more. A throw leaves the run's facts as they were — the worker's tools then say unknown.
  let read = x.read;
  if (w.prepare) {
    try {
      read = { ...x.read, facts: await w.prepare(x.read.facts, run, x.now) };
    } catch (e) {
      console.error(`[ops] turn prepare failed for run ${run.id}; the worker reads the run's facts only:`, e instanceof Error ? e.message : e);
    }
  }

  // What the turn has read (D-ORC69 cites these by id) and when, in tool order; what it has acted on.
  const facts = new Map<string, OpsFact & { seq: number }>();
  const taken = new Set<string>();
  let lastActSeq = 0;
  let acted = false;
  /** Set when the action path ended the run mid-turn; held in an object so the closure's write is seen. */
  const stop: { by: Exclude<ActResult, "next"> | null } = { by: null };
  const subjectDrivers = new Set(x.codePlan.map((a) => a.driverId).filter((id): id is string => id !== null));
  const registry = d.registry ?? ACTION_REGISTRY;
  let toolErrors = 0;
  const h = (): HarnessContext => ({ run, pb, read, subjectDrivers, facts, taken, registry, store: d.store, ...(d.suppression ? { suppression: d.suppression } : {}), ...(d.position ? { position: d.position } : {}), now: d.now() });

  const reads = new Map(w.readTools.map((t) => [t.def.key, t]));
  const actions = new Map(w.actionTools.map((t) => [toolName(t.key), t]));
  const tools: TurnTool[] = [
    ...w.readTools.filter((t) => card.tools.read.includes(t.def.key)).map((t) => ({ name: t.def.key, description: t.def.description, inputSchema: strictToolSchema(t.def.input, t.def.key) })),
    ...w.actionTools.filter((t) => card.tools.action.includes(t.key)).map((t) => ({ name: toolName(t.key), description: t.description, inputSchema: strictToolSchema(t.input, t.key) })),
    { name: DECIDE, description: `End this turn. Exactly one of: ${OPS_DECIDE_OUTCOMES.join(", ")}. resolved and legit must cite the ids of facts you read in this turn; resolved needs one read after your last action. waiting is clamped to ${card.recheckMin.min}–${card.recheckMin.max} minutes. Fill the fields your outcome uses — resolved: factIds; waiting: minutes; escalate: reason; legit: reason and factIds — and set the others to null.`, inputSchema: strictToolSchema(opsDecideWireSchema, DECIDE) },
  ];

  const callTool = async (name: string, input: unknown) => {
    toolSeq += 1;
    const key = `tool_${toolSeq}`;
    const readTool = reads.get(name);
    if (readTool && card.tools.read.includes(name)) {
      const out = readTool.read(read.facts);
      for (const f of out.facts) facts.set(f.id, { ...f, seq: toolSeq });
      await rec(key, "tool", "done", { detail: { tool: name, kind: "read", factIds: out.facts.map((f) => f.id) } });
      return { content: out.facts.map(({ id, text, observedAt }) => ({ id, text, observedAt })) };
    }
    const actionTool = actions.get(name);
    const verdict = await checkAction(h(), actionTool, actionTool?.key ?? name, input);
    if (!verdict.ok) {
      toolErrors += 1;
      await rec(key, "tool", "held", { holdReason: verdict.check, detail: { tool: name, kind: "action", input, held: verdict.check, why: verdict.words } });
      return { content: { refused: verdict.check, why: verdict.words }, isError: true };
    }
    // D-ORC118: the position re-read at this call goes on the step, so the wrong-fact check judges the act on it.
    await rec(key, "tool", "done", { detail: { tool: name, kind: "action", input, capability: verdict.planned.capability, ...(verdict.positionNow ? { positionNow: verdict.positionNow } : {}) } });
    const r = await x.act(verdict.planned);
    taken.add(verdict.planned.stepKey);
    lastActSeq = toolSeq;
    acted = true;
    if (r !== "next") {
      stop.by = r;
      return { content: {}, stop: true };
    }
    const step = await d.store.readStep(run.org_id, run, verdict.planned.stepKey, x.cycle);
    return { content: { done: step?.outcome === "would_act" ? "Recorded, not sent: this worker is in shadow." : "Done." } };
  };

  const validateFinal = async (input: unknown) => {
    const p = opsDecideSchema.safeParse(input);
    if (!p.success) return { ok: false as const, error: p.error.issues.map((i) => `${i.path.join(".") || "decide"}: ${i.message}`).join("; ") };
    const v = p.data;
    if ("factIds" in v) {
      const unknown = v.factIds.filter((id) => !facts.has(id));
      if (unknown.length) return { ok: false as const, error: `Cite only facts you read in this turn; not read: ${unknown.join(", ")}.` };
      // D-ORC69: resolved needs a fact read AFTER the last action. Facts read before it describe the problem the
      // action was for. An action in an EARLIER wake counts too (ORC-W2): a driver's answer can wake the run minutes
      // after it, inside a fact's freshness bound, so the fact must also have been OBSERVED after that act.
      const after = (id: string) => facts.get(id)!.seq > lastActSeq && Date.parse(facts.get(id)!.observedAt) > priorActMs;
      if (v.outcome === "resolved" && !v.factIds.some(after)) {
        const since = priorActAt ? ` observed after this problem's last action (${priorActAt})` : "";
        return { ok: false as const, error: `resolved needs a fact read after your last action${since} showing the problem gone.` };
      }
    }
    if (v.outcome === "legit" && !card.legitReasons.includes(v.reason)) return { ok: false as const, error: `legit's reason must be one of: ${card.legitReasons.join(", ")}.` };
    // D-RW79: a close the worker's record must show (the road worker's `driver_sent` names THIS run's own send).
    if (v.outcome === "legit" && w.confirmLegit) {
      const refused = await w.confirmLegit(v.reason, run).catch((e: unknown) => `the record could not be read (${e instanceof Error ? e.message : String(e)}); do not close it this way`);
      if (refused) return { ok: false as const, error: refused };
    }
    return { ok: true as const, value: v };
  };

  let rounds = 0;
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0, latency: 0, fellBack: false, stop: "" };
  const system = w.system();
  const out = await runToolTurn({
    client: turnDeps.client, model: turnDeps.model, effort: card.effort, system: system.text, promptVersion: system.version,
    opening: w.opening(read.facts, run), tools, finalTool: DECIDE, maxToolCalls: card.maxToolCalls,
    validateFinal, callTool,
    onRound: async (ai) => {
      rounds += 1;
      Object.assign(usage, { input: usage.input + ai.inputTokens, cacheRead: usage.cacheRead + ai.cacheReadTokens, cacheWrite: usage.cacheWrite + ai.cacheWriteTokens, output: usage.output + ai.outputTokens, cost: usage.cost + ai.costMicroUsd, latency: usage.latency + ai.latencyMs, fellBack: usage.fellBack || ai.fellBack, stop: ai.stopReason });
      await rec(`turn_${rounds}`, "turn", "done", { ai, detail: { round: rounds } });
    },
    prices: turnDeps.prices,
    deadlineMs: turnDeps.deadlineMs ?? OPS_TURN_DEADLINE_MS,
  });
  // D-ORC77a: one line per turn, beside the tick's — what the alarms (fallback rate, budget, p95) read (turnMetric.ts).
  writeTurnMetric({
    opsMetric: "turn", turns: 1, orgId: run.org_id, playbook: c.key, runId: run.id, model: turnDeps.model, rounds, toolCalls: toolSeq,
    inputTokens: usage.input, cacheReadTokens: usage.cacheRead, cacheWriteTokens: usage.cacheWrite, outputTokens: usage.output, costMicroUsd: usage.cost,
    latencyMs: usage.latency, stopReason: usage.stop || null, fallback: out.kind === "failed" ? 1 : 0, modelFallback: usage.fellBack ? 1 : 0,
    budgetUsedPct: budgetPct(spent + usage.cost, ceiling), toolErrors, result: out.kind === "failed" ? `failed:${out.reason}` : out.kind,
  });

  if (out.kind === "stopped") {
    if (stop.by) return { kind: "settled", ...stop.by };
    throw new Error("the turn stopped without an action result"); // runToolTurn stops only when callTool says so
  }
  if (out.kind === "failed") return fallback(out.reason, acted, out.detail);
  return settleDecision(out.decision as OpsDecide);

  async function settleDecision(v: OpsDecide): Promise<TurnOutcome> {
    // `summary` beside the decision as a plain string: what the desk timeline shows (OPS_TIMELINE_DETAIL_KEYS, C5).
    await rec(DECIDE, "decide", "done", { detail: { decision: v, summary: v.summary } });
    switch (v.outcome) {
      case "resolved":
        return { kind: "settled", verdict: "resolved", settle: { event: "resolve", outcome: "fixed" }, cancel: "resolved_fixed" };
      case "legit":
        return { kind: "settled", verdict: "resolved", settle: { event: "resolve", outcome: "not_a_problem" }, cancel: "resolved_not_a_problem" };
      case "waiting": {
        const min = clamp(v.minutes, card.recheckMin.min, card.recheckMin.max);
        if (acted) return waitAfterAct(min);
        // Nothing acted: a re-check, not a cycle — no `wait` step, so no action key moves on (ORC-K3b's rule).
        return { kind: "settled", verdict: "waiting", settle: { event: "wait", dueAt: minutesFrom(x.now, min) } };
      }
      case "escalate":
        await rec("escalate", "escalate", "held", { holdReason: OPS_WORKER_ESCALATED, detail: { reason: v.reason } });
        return { kind: "settled", verdict: "held", settle: { event: "hold", reason: OPS_WORKER_ESCALATED }, cancel: OPS_WORKER_ESCALATED };
    }
  }
}
