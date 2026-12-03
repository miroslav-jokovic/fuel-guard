// The orchestrator's runner (OPERATIONS-ORCHESTRATOR-PLAN ORC-K3; D-ORC4, D-ORC6, D-ORC11, D-ORC14, D-ORC15).
//
// A 30-second tick in the `general` lane — one process fleet-wide (docs/WORKER-DEPLOYMENT.md) — claims due
// runs (0691 `ops_claim_runs`: FOR UPDATE SKIP LOCKED + a lease) and walks each one cycle:
//
//   switches → facts fresh? (D-ORC6) → problem gone? → gate → for each planned action:
//       switches AGAIN (D-ORC11: read before every action, never cached from run start)
//       → already decided this cycle? (replay repeats nothing) → limits → watch | confirm | act
//   → wait for the recheck.
//
// What makes a restart safe is the ORDER of writes, not the process: a step row is written before its effect;
// an action's outbox row is opened `pending` and moved to `sent` BEFORE the outside call. So a process that
// dies anywhere leaves either "never called" (pending — safe to call) or "maybe called" (sent — recorded
// `unverified` for the reconcile, never resent, D-ORC15). The cycle number, not the claim count, is the
// attempt in every action key: a run re-claimed after a crash computes the same key and finds its row.
//
// ORC-K5 (D-ORC31, D-ORC33): every act step, and every verify step whose hold or facts changed, stores the facts
// it decided on (`detail.facts`, ≤ 4 KB) so a person can review it; and every send is judged by the machine harm
// checker the moment it returns — a harmful one trips the breaker in the same transaction that records it.
import { createHash } from "node:crypto";
import {
  ACTION_REGISTRY,
  actionReachesDriver,
  checkHarm,
  effectiveMode,
  freshnessHold,
  harmCheckStepKey,
  isRecheckHold,
  orgPlaybookMode,
  opsIdempotencyKey,
  opsStoredFacts,
  policyPrincipal,
  type ActionContract,
  type OpsLimits,
  type OpsMode,
  type OpsStepOutcome,
} from "@silvicom/shared";
import type { AuditEntry } from "../../lib/audit.js";
import type { AnyPlaybookRuntime, OpsActionExecutor, OpsPlannedAction } from "./runtime.js";
import type { OpsRunRow, OpsStore } from "./store.js";

export interface OpsRunnerDeps {
  store: OpsStore;
  playbooks: ReadonlyMap<string, AnyPlaybookRuntime>;
  executors: Readonly<Record<string, OpsActionExecutor>>;
  /** ACTION_REGISTRY in production; a test passes its own. */
  registry?: Readonly<Record<string, ActionContract>>;
  audit(entry: AuditEntry): Promise<boolean>;
  /** First instant of the org's local day (D-ORC11 limits are per carrier day, never the UTC day). */
  dayStart(orgId: string, now: Date): Promise<string>;
  worker: string;
  now(): Date;
}

export type OpsRunVerdict = "waiting" | "awaiting_confirm" | "resolved" | "held" | "cancelled" | "failed";

/** The engine's own hold reasons beyond OPS_ENGINE_HOLDS' fact and limit holds. */
const KILL_SWITCH = "kill_switch";

/** sha256 of the facts with keys sorted, so the same facts always hash the same (AI-NATIVE §10). */
export function factsHash(facts: unknown): string {
  const stable = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(stable) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable((v as Record<string, unknown>)[k])])) : v;
  return createHash("sha256").update(JSON.stringify(stable(facts)) ?? "null").digest("hex");
}

/** Walks one claimed run one cycle. Every exit settles the run exactly once. */
export async function runOne(d: OpsRunnerDeps, run: OpsRunRow): Promise<OpsRunVerdict> {
  const settle = async (v: OpsRunVerdict, s: Parameters<OpsStore["settleRun"]>[2]) => (await d.store.settleRun(run, d.worker, s), v);
  const pb = d.playbooks.get(run.playbook_key);
  if (!pb) return settle("failed", { event: "fail", reason: `no playbook "${run.playbook_key}" is loaded in this runner` });
  const c = pb.contract;
  const now = d.now();

  // A playbook switched off ends its open runs rather than leaving them to wake and stop again each cycle.
  const sw = await d.store.readSwitches(run.org_id, c.key);
  if (sw.globalDisabled || orgPlaybookMode(sw.playbookMode, sw.orgCap) === "off") return settle("cancelled", { event: "cancel", reason: KILL_SWITCH });

  const cycle = (await d.store.countWaits(run.org_id, run, now)) + 1;
  const step = (stepKey: string, attempt: number, kind: "verify" | "resolve" | "wait" | "escalate", outcome: OpsStepOutcome, extra: { holdReason?: string; detail?: Record<string, unknown>; factsHash?: string } = {}) =>
    d.store.recordStep({ orgId: run.org_id, run, stepKey, attempt, kind, outcome, principal: policyPrincipal(c.key), detail: { playbook: c.key, ...extra.detail }, holdReason: extra.holdReason ?? null, factsHash: extra.factsHash ?? null });

  if (cycle > c.maxAttempts) {
    // The playbook did what it may and the problem is still there: a person's turn (D-ORC22's ladder is lane C's).
    await step("escalate", cycle, "escalate", "held", { holdReason: "attempts_exhausted" });
    return settle("held", { event: "hold", reason: "attempts_exhausted" });
  }

  const read = await pb.gather(run.org_id, run, now);
  const hash = factsHash(read.facts);
  const stored = storedFacts(c.key, read.facts);
  // D-ORC31: a verify step stores its facts only when its hold or its facts hash changed since the run's last one.
  const prev = await d.store.lastVerify(run.org_id, run);
  const verified = (holdReason: string | null, detail: Record<string, unknown> = {}) =>
    prev && prev.holdReason === holdReason && prev.factsHash === hash ? detail : { ...detail, ...stored };
  // The verify step is keyed per CLAIM: every decision the runner made is on the record, including a re-claim's.
  const attempt = Math.max(1, run.attempts);
  const stale = freshnessHold(c.facts, read.observedAt, now);
  if (stale) {
    await step("verify", attempt, "verify", "held", { holdReason: stale.hold, detail: verified(stale.hold, { fact: stale.fact }), factsHash: hash });
    return settle("held", { event: "hold", reason: `${stale.hold}: ${stale.fact}` });
  }
  const outcome = pb.resolved(read.facts);
  if (outcome) {
    await step("resolve", attempt, "resolve", "done", { detail: { outcome }, factsHash: hash });
    return settle("resolved", { event: "resolve", outcome });
  }
  const gate = c.gate(read.facts);
  if ("hold" in gate) {
    if (isRecheckHold(c, gate.hold)) {
      // "Not yet" (ORC-K3b): the hold is on the record, the run stays open and is asked again. No `wait` STEP
      // is written — `countWaits` counts the playbook's own acted cycles, and a re-check is not one, so
      // waiting at a dock for an hour spends none of `maxAttempts` and no action key moves to a new cycle.
      const dueAt = new Date(now.getTime() + c.holdRecheckMin! * 60_000).toISOString();
      await step("verify", attempt, "verify", "held", { holdReason: gate.hold, factsHash: hash, detail: verified(gate.hold, { recheckAt: dueAt }) });
      return settle("waiting", { event: "wait", dueAt });
    }
    await step("verify", attempt, "verify", "held", { holdReason: gate.hold, factsHash: hash, detail: verified(gate.hold) });
    return settle("held", { event: "hold", reason: gate.hold });
  }
  await step("verify", attempt, "verify", "done", { factsHash: hash, detail: verified(null) });

  for (const a of pb.plan(read.facts, run)) {
    const r = await actOne(d, run, pb, a, cycle, { hash, stored, facts: read.facts }, now);
    if (r !== "next") return settle(r.verdict, r.settle);
  }

  const dueAt = new Date(now.getTime() + c.recheckAfterMin * 60_000).toISOString();
  await step("wait", cycle, "wait", "done", { detail: { dueAt } });
  return settle("waiting", { event: "wait", dueAt });
}

type ActResult = "next" | { verdict: OpsRunVerdict; settle: Parameters<OpsStore["settleRun"]>[2] };

/** This cycle's facts, as hashed, as stored on a step (D-ORC31), and as handed to the harm check (D-ORC33). */
interface CycleFacts {
  hash: string;
  stored: Record<string, unknown>;
  facts: unknown;
}

/** `opsStoredFacts`, with a facts payload too big to store said out loud: a decision nobody can re-read. */
function storedFacts(playbookKey: string, facts: unknown): Record<string, unknown> {
  const out = opsStoredFacts(facts);
  if ("factsOmittedBytes" in out) console.warn("[ops] facts too large to store on the step; reviewers will see none", { playbook: playbookKey, bytes: out.factsOmittedBytes });
  return out;
}

/** One planned action under the mode read for it NOW. "next" = carry on to the run's next action. */
async function actOne(d: OpsRunnerDeps, run: OpsRunRow, pb: AnyPlaybookRuntime, a: OpsPlannedAction, cycle: number, cf: CycleFacts, now: Date): Promise<ActResult> {
  const c = pb.contract;
  const registry = d.registry ?? ACTION_REGISTRY;
  const contract = registry[a.capability];
  if (!contract || !c.actions.includes(a.capability)) return { verdict: "failed", settle: { event: "fail", reason: `action "${a.capability}" is not declared by ${c.key} or not in the registry` } };

  const sw = await d.store.readSwitches(run.org_id, c.key);
  const mode = effectiveMode({
    globalDisabled: sw.globalDisabled,
    orgMode: orgPlaybookMode(sw.playbookMode, sw.orgCap),
    pilotVehicleIds: sw.pilotVehicleIds,
    holdoutVehicleIds: sw.holdoutVehicleIds,
    pilotAll: sw.pilotAll,
    vehicleId: run.vehicle_id,
    actionRisk: contract.risk,
  });
  const principal = policyPrincipal(c.key);
  const record = (outcome: OpsStepOutcome, extra: { holdReason?: string; actionId?: string; why?: string } = {}) =>
    d.store.recordStep({
      orgId: run.org_id, run, stepKey: a.stepKey, attempt: cycle, kind: "act", outcome, mode, principal, factsHash: cf.hash,
      holdReason: extra.holdReason ?? null, actionId: extra.actionId ?? null,
      detail: { playbook: c.key, capability: a.capability, driverId: a.driverId, ...(extra.why ? { why: extra.why } : {}), ...cf.stored },
    });

  // Read immediately before the action: a switch thrown between two actions stops the second (D-ORC11).
  if (mode === "off") {
    await record("skipped", { why: KILL_SWITCH });
    return { verdict: "cancelled", settle: { event: "cancel", reason: KILL_SWITCH } };
  }

  const limits: OpsLimits = { ...c.limits, ...(sw.limits ?? {}) };
  const send: SendContext = { pb, facts: cf.facts, limits, now };
  const prior = await d.store.readStep(run.org_id, run, a.stepKey, cycle);
  if (prior) return resumeAction(d, run, a, contract, mode, prior, cycle, send);

  const counted: OpsStepOutcome[] = mode === "watch" ? ["would_act"] : ["acted", "awaiting_confirm"];
  const since = await d.dayStart(run.org_id, now);
  const orgToday = await d.store.countSteps(run.org_id, c.key, counted, since, null);
  const driverToday = a.driverId ? await d.store.countSteps(run.org_id, c.key, counted, since, a.driverId) : null;
  const limit = orgToday >= limits.perOrgPerDay ? "org_limit" : driverToday !== null && driverToday >= limits.perDriverPerDay ? "driver_limit" : null;
  if (limit) {
    await record("held", { holdReason: limit });
    return { verdict: "held", settle: { event: "hold", reason: limit } };
  }

  if (mode === "watch") {
    // Watch: what it WOULD do is the evidence promotion reads (D-ORC11). Nothing is opened, nothing is sent.
    await record("would_act");
    return "next";
  }
  if (!d.executors[a.capability]) {
    await record("held", { holdReason: "no_executor" });
    return { verdict: "held", settle: { event: "hold", reason: `no_executor: ${a.capability}` } };
  }
  const opened = await d.store.openAction({ orgId: run.org_id, run, stepKey: a.stepKey, attempt: cycle, capability: a.capability, principal, request: a.request });
  if (mode === "confirm") {
    await record("awaiting_confirm", { actionId: opened.actionId });
    return { verdict: "awaiting_confirm", settle: { event: "request_confirm" } };
  }
  await record("acted", { actionId: opened.actionId });
  await execute(d, run, a, contract, mode, opened.actionId, null, cycle, send);
  return "next";
}

/** What a send needs beyond the action: its playbook, this cycle's facts and the limits read for it. */
interface SendContext {
  pb: AnyPlaybookRuntime;
  facts: unknown;
  limits: OpsLimits;
  now: Date;
}

/**
 * The step for this key was already written — by this cycle before a crash, or before a person confirmed.
 * Nothing is decided again; only an action that provably never started may run.
 */
async function resumeAction(d: OpsRunnerDeps, run: OpsRunRow, a: OpsPlannedAction, contract: ActionContract, mode: OpsMode, prior: { outcome: OpsStepOutcome; actionId: string | null }, cycle: number, send: SendContext): Promise<ActResult> {
  if (!prior.actionId) return "next"; // would_act, held or skipped: decided, recorded, done
  const action = await d.store.readAction(run.org_id, prior.actionId);
  if (!action) return { verdict: "failed", settle: { event: "fail", reason: `step names action ${prior.actionId}, which does not exist` } };
  if (action.status === "sent") {
    // Marked sent, then the process died: the call may have reached the vendor. Never resent (D-ORC15).
    await d.store.actionTransition(run.org_id, prior.actionId, "mark_unverified", null, "runner restarted mid-call");
    return "next";
  }
  if (action.status !== "pending") return "next";
  if (action.approvedBy === null && mode !== "act") return { verdict: "awaiting_confirm", settle: { event: "request_confirm" } };
  await execute(d, run, a, contract, mode, prior.actionId, action.approvedBy, cycle, send);
  return "next";
}

async function execute(d: OpsRunnerDeps, run: OpsRunRow, a: OpsPlannedAction, contract: ActionContract, mode: OpsMode, actionId: string, approvedBy: string | null, cycle: number, send: SendContext): Promise<void> {
  const key = send.pb.contract.key;
  const executor = d.executors[a.capability]!;
  const idempotencyKey = opsIdempotencyKey(run.id, a.stepKey, cycle);
  // BEFORE the call: from here a crash means "maybe sent", which is reconciled, never retried.
  await d.store.actionTransition(run.org_id, actionId, "mark_sent");
  let out: Awaited<ReturnType<OpsActionExecutor["execute"]>>;
  try {
    out = await withTimeout(executor.execute({ orgId: run.org_id, actionId, idempotencyKey, request: a.request }), contract.timeoutMs);
  } catch (e) {
    out = { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
  }
  const status =
    out.kind === "succeeded"
      ? await d.store.actionTransition(run.org_id, actionId, "succeed", out.result)
      : out.kind === "failed"
        ? await d.store.actionTransition(run.org_id, actionId, "fail", null, out.error)
        : await d.store.actionTransition(run.org_id, actionId, "mark_unverified", null, out.error);
  // The policy acted, not a person: actor null, principal named (AI-NATIVE §10). A confirmer is named too.
  await d.audit({
    orgId: run.org_id,
    actorId: null,
    action: `ops.action.${status}`,
    entity: "ops_action",
    entityId: actionId,
    meta: { principal: policyPrincipal(key), playbook: key, playbookVersion: run.playbook_version, capability: a.capability, runId: run.id, mode, approvedBy },
  });
  // A call that failed reached nobody; anything else may have (`unverified` included), so it is judged.
  if (status !== "failed") await judgeSend(d, run, a, contract, actionId, cycle, send);
}

/**
 * D-ORC33's machine check of one send, the moment it returns: the seven machine kinds over the facts the cycle
 * decided on and the engine's own ledger, recorded as the send's `harm_<step>` step. Harmful → 0703 appends
 * `harm_flagged` and lowers the playbook to `watch` in the same transaction; the next action of this very cycle
 * reads the switches again (D-ORC11) and finds Watch.
 *
 * A check that throws is logged and the run carries on: the send already happened, and a send with no check is
 * counted `harmUnchecked` by the evidence, which refuses `confirm → act` — the missing record fails closed.
 */
async function judgeSend(d: OpsRunnerDeps, run: OpsRunRow, a: OpsPlannedAction, contract: ActionContract, actionId: string, cycle: number, send: SendContext): Promise<void> {
  const c = send.pb.contract;
  try {
    const counted: OpsStepOutcome[] = ["acted", "awaiting_confirm"];
    const since = await d.dayStart(run.org_id, send.now);
    const org = await d.store.countSteps(run.org_id, c.key, counted, since, null);
    const driver = a.driverId ? await d.store.countSteps(run.org_id, c.key, counted, since, a.driverId) : null;
    const priorSends = await d.store.countSends(run.org_id, run, a.stepKey, actionId);
    const check = checkHarm({
      driverFacing: actionReachesDriver(contract),
      recipientDriverId: a.driverId,
      facts: send.pb.harmFacts?.(send.facts, a) ?? {},
      engine: { priorSendsForStep: priorSends, today: { driver, org }, limits: send.limits },
    });
    const out = await d.store.recordHarmCheck({
      orgId: run.org_id, run, actionId, stepKey: harmCheckStepKey(a.stepKey), attempt: cycle, principal: policyPrincipal(c.key), harmful: check.harmful, unchecked: check.unchecked,
    });
    if (check.harmful.length > 0) {
      // The breaker's own alarm (D-ORC42, ORC-K6) reads this line; the urgent engine case is ORC-K6's (D-ORC40).
      console.error("[ops] harmful send", { orgId: run.org_id, playbook: c.key, version: run.playbook_version, actionId, kinds: check.harmful, demoted: out.demoted });
    }
  } catch (e) {
    console.error("[ops] harm check failed; the send counts as unchecked", { orgId: run.org_id, playbook: c.key, actionId, error: e instanceof Error ? e.message : String(e) });
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
}
