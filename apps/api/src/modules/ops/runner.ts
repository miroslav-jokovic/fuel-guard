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
//
// ORC-K6, the engine rails (§4b):
// - D-ORC35: before any driver-facing action, the engine's one suppression (`in_shop`, `inactive`, `driving`) —
//   recorded as the verify step's hold and asked again every 15 minutes, spending no attempt; office actions in
//   the same plan still run.
// - D-ORC38: an executor's "not now" defers the action (pending until its not-before, no attempt spent) and the run
//   waits for it; the gate re-runs on fresh facts before the deferred send, and a gate that now holds — or a run
//   that ends — cancels what the run still holds. A Samsara deferral on the facts read waits the same way.
//   `opted_out` is a recorded hold, never a failure.
// - D-ORC39: a confirmed action is an act — its run writes the `acted` step naming who approved, and the limits
//   count approved actions before they run. Executors are told `policy:<key>@<version>` and the approver.
//   An approval-`none` action (a case) runs in confirm without waiting: the case IS the checkpoint (D-ORC40).
// - D-ORC40: a limit breach opens the playbook's `limit_breach` engine case, in every mode but off.
// - D-ORC118: right before acting, the truck's live-map row (`vehicle_positions`) is read again and must be fresh and
//   in the same place as the decision's (`positionRail.ts`) — here before the code rule's actions, in the harness
//   before each of a worker's; and the suppression holds `duty_disagree` when the live clock and the ELD log differ.
// - D-ORC36: a source whose breaker is open holds the run `connector_stale` before it gathers (breakerRails.ts).
// - D-ORC43: a verify step that leaves the run waiting is written when its hold or facts hash changed, and
//   otherwise at most every OPS_VERIFY_HEARTBEAT_MIN — not on every re-check.
import { createHash } from "node:crypto";
import {
  ACTION_REGISTRY,
  actionReachesDriver,
  checkHarm,
  effectiveMode,
  freshnessHold,
  harmCheckStepKey,
  isRecheckHold,
  needsDeskConfirm,
  OPS_MODE_RANK,
  orgPlaybookMode,
  opsDeferredMaxMin,
  opsIdempotencyKey,
  opsStoredFacts,
  OPS_BREAKER_HOLD,
  OPS_BREAKER_RECHECK_MIN,
  OPS_DEFERRED_HOLD,
  OPS_POSITION_RECHECK_MIN,
  OPS_SUPPRESSION_RECHECK_MIN,
  OPS_VERIFY_HEARTBEAT_MIN,
  policyPrincipal,
  type ActionContract,
  type OpsLimits,
  type OpsMode,
  type OpsStepOutcome,
} from "@silvicom/shared";
import type { AuditEntry } from "../../lib/audit.js";
import { openBreakerFor, openConnectorCase, type OpsTickMetrics } from "./breakerRails.js";
import { actsToday, auditAction, callExecutor, cancelPending, limitHit, openEngineCase, readSwitchesOrNull, shadowStop, SWITCH_UNREADABLE_RECHECK_MIN, suppressionFor } from "./runnerRails.js";
import { OPS_RUNNER_INTERVAL_MS, type AnyPlaybookRuntime, type OpsActionExecutor, type OpsDeferralOf, type OpsPlannedAction, type OpsPositionReader, type OpsSourceHealthReader, type OpsSuppressionReader } from "./runtime.js";
import { checkPositionNow } from "./positionRail.js";
import type { OpsRunRow, OpsSettle, OpsStore } from "./store.js";
import { runTurn, type OpsTurnDeps } from "./turn/runTurn.js";

export interface OpsRunnerDeps {
  store: OpsStore;
  playbooks: ReadonlyMap<string, AnyPlaybookRuntime>;
  executors: Readonly<Record<string, OpsActionExecutor>>;
  /** ACTION_REGISTRY in production; a test passes its own. */
  registry?: Readonly<Record<string, ActionContract>>;
  audit(entry: AuditEntry): Promise<boolean>;
  /** First instant of the org's local day (D-ORC11 limits are per carrier day, never the UTC day). */
  dayStart(orgId: string, now: Date): Promise<string>;
  /**
   * D-ORC35: asked before every driver-facing action (orchestration/opsRails.ts composes it). Required where the
   * runner is STARTED (`OpsRunnerInputs`), so production can never run without it; optional here only so a test
   * that is not about suppression need not stub it — absent reads as "nothing suppressed".
   */
  suppression?: OpsSuppressionReader;
  /** D-ORC118: the truck's live-map row, read again right before acting (positionRail.ts); absent = not re-read. */
  position?: OpsPositionReader;
  /** D-ORC38: the deferral an error carries (lane M's governor); absent = no error is a deferral. */
  deferralOf?: OpsDeferralOf;
  /** D-ORC36: each source's freshness for an org (orchestration/opsRails.ts); absent = no breaker opens. */
  sourceHealth?: OpsSourceHealthReader;
  /** D-ORC36: the breaker openings a connector case was already asked for, for the process's life. */
  breakerCases?: Set<string>;
  /** D-ORC42: this tick's counters (scheduler.ts makes one per tick). */
  metrics?: OpsTickMetrics;
  /** ORC-W1: the model for a playbook with a worker (turn/runTurn.ts); absent = its code rule decides. */
  turn?: OpsTurnDeps;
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

const minutesFrom = (now: Date, min: number) => new Date(now.getTime() + min * 60_000).toISOString();

/** Walks one claimed run one cycle. Every exit settles the run exactly once. */
export async function runOne(d: OpsRunnerDeps, run: OpsRunRow): Promise<OpsRunVerdict> {
  // `cancel`: why whatever the run still holds is cancelled first (D-ORC38) — every exit but a wait for a deferral
  // or for a person. A wait for "not yet" cancels too: the gate that decided the pending action now holds.
  const settle = async (v: OpsRunVerdict, s: OpsSettle, cancel: string | null = null) => {
    if (cancel) await cancelPending(d, run, cancel);
    await d.store.settleRun(run, d.worker, s);
    return v;
  };
  const pb = d.playbooks.get(run.playbook_key);
  if (!pb) return settle("failed", { event: "fail", reason: `no playbook "${run.playbook_key}" is loaded in this runner` }, "no_playbook");
  const c = pb.contract;
  const now = d.now();

  // A playbook switched off ends its open runs rather than leaving them to wake and stop again each cycle. One that
  // could not be read holds instead: nothing acts, no step is written (the store may be what failed), the cycle does
  // not move, and the next claim reads again.
  const sw = await readSwitchesOrNull(d, run, c.key);
  if (!sw) return settle("waiting", { event: "wait", dueAt: minutesFrom(now, SWITCH_UNREADABLE_RECHECK_MIN) });
  if (sw.globalDisabled || orgPlaybookMode(sw.playbookMode, sw.orgCap) === "off") return settle("cancelled", { event: "cancel", reason: KILL_SWITCH }, KILL_SWITCH);

  const cycle = (await d.store.countWaits(run.org_id, run, now)) + 1;
  const step = (stepKey: string, attempt: number, kind: "verify" | "resolve" | "wait" | "escalate", outcome: OpsStepOutcome, extra: { holdReason?: string; detail?: Record<string, unknown>; factsHash?: string } = {}) =>
    d.store.recordStep({ orgId: run.org_id, run, stepKey, attempt, kind, outcome, principal: policyPrincipal(c.key), detail: { playbook: c.key, ...extra.detail }, holdReason: extra.holdReason ?? null, factsHash: extra.factsHash ?? null });
  // The verify step is keyed per CLAIM: every decision the runner made is on the record, including a re-claim's.
  const attempt = Math.max(1, run.attempts);

  if (cycle > c.maxAttempts) {
    // The playbook did what it may and the problem is still there: a person's turn (D-ORC22's ladder is lane C's).
    await step("escalate", cycle, "escalate", "held", { holdReason: "attempts_exhausted" });
    return settle("held", { event: "hold", reason: "attempts_exhausted" }, "attempts_exhausted");
  }

  const prev = await d.store.lastVerify(run.org_id, run);
  // D-ORC43: a hold that leaves the run waiting, unchanged since the last verify step (same hold, same facts) and
  // said less than OPS_VERIFY_HEARTBEAT_MIN ago, is not written again. The settle still records the re-check.
  const waitVerify = async (holdReason: string, hash: string | null, detail: Record<string, unknown>) => {
    const same = prev && prev.holdReason === holdReason && prev.factsHash === hash && now.getTime() - Date.parse(prev.at) < OPS_VERIFY_HEARTBEAT_MIN * 60_000;
    if (!same) await step("verify", attempt, "verify", "held", { holdReason, detail, ...(hash ? { factsHash: hash } : {}) });
  };

  // D-ORC36: a stale source holds the run before it gathers anything — the breaker wraps gather AND act.
  const breaker = await openBreakerFor(d, run, c, now, OPS_RUNNER_INTERVAL_MS);
  if (breaker) {
    await openConnectorCase(d, run, pb, breaker, cycle, now);
    const dueAt = minutesFrom(now, OPS_BREAKER_RECHECK_MIN);
    await waitVerify(OPS_BREAKER_HOLD, null, { source: breaker.source, openedAt: breaker.openedAt, recheckAt: dueAt });
    return settle("waiting", { event: "wait", dueAt }, OPS_BREAKER_HOLD);
  }

  let read: Awaited<ReturnType<AnyPlaybookRuntime["gather"]>>;
  try {
    read = await pb.gather(run.org_id, run, now);
  } catch (e) {
    // D-ORC38 / ORC-M4: Samsara said "not now" (a 429's Retry-After, the governor's empty bucket). Nothing was
    // decided, so nothing is cancelled and no attempt is spent; the run asks again at that time.
    const deferral = d.deferralOf?.(e) ?? null;
    if (!deferral) throw e;
    await waitVerify(OPS_DEFERRED_HOLD, null, { why: deferral.reason, recheckAt: deferral.until });
    return settle("waiting", { event: "wait", dueAt: deferral.until });
  }
  const hash = factsHash(pb.decisionFacts ? pb.decisionFacts(read.facts) : read.facts);
  const stored = storedFacts(c.key, read.facts);
  // D-ORC31: a verify step stores its facts only when its hold or its facts hash changed since the run's last one.
  const verified = (holdReason: string | null, detail: Record<string, unknown> = {}) =>
    prev && prev.holdReason === holdReason && prev.factsHash === hash ? detail : { ...detail, ...stored };
  const stale = freshnessHold(c.facts, read.observedAt, now);
  if (stale) {
    await step("verify", attempt, "verify", "held", { holdReason: stale.hold, detail: verified(stale.hold, { fact: stale.fact }), factsHash: hash });
    return settle("held", { event: "hold", reason: `${stale.hold}: ${stale.fact}` }, stale.hold);
  }
  const outcome = pb.resolved(read.facts);
  if (outcome) {
    await step("resolve", attempt, "resolve", "done", { detail: { outcome }, factsHash: hash });
    return settle("resolved", { event: "resolve", outcome }, `resolved_${outcome}`);
  }
  const gate = c.gate(read.facts);
  if ("hold" in gate) {
    if (isRecheckHold(c, gate.hold)) {
      // "Not yet" (ORC-K3b): the hold is on the record, the run stays open and is asked again. No `wait` STEP
      // is written — `countWaits` counts the playbook's own acted cycles, and a re-check is not one, so
      // waiting at a dock for an hour spends none of `maxAttempts` and no action key moves to a new cycle.
      const dueAt = minutesFrom(now, c.holdRecheckMin!);
      await waitVerify(gate.hold, hash, verified(gate.hold, { recheckAt: dueAt }));
      return settle("waiting", { event: "wait", dueAt }, gate.hold);
    }
    await step("verify", attempt, "verify", "held", { holdReason: gate.hold, factsHash: hash, detail: verified(gate.hold) });
    return settle("held", { event: "hold", reason: gate.hold }, gate.hold);
  }

  // D-ORC35: the gate says act; may the driver be messaged now? Asked of the planned driver-facing actions only.
  const planned = pb.plan(read.facts, run);
  const suppressed = await suppressionFor(d, run, planned, now, pb.usedDutyStatus?.(read.facts) ?? null);
  const held = [...suppressed.values()][0] ?? null;
  const recheckAt = minutesFrom(now, OPS_SUPPRESSION_RECHECK_MIN);
  // D-ORC118: and is the truck still where these facts put it? Its live-map row, read again right before acting.
  const pos = held ? null : await checkPositionNow(d.position, run, pb, read.facts, now);
  if (pos?.verdict) {
    const dueAt = minutesFrom(now, OPS_POSITION_RECHECK_MIN);
    await waitVerify(pos.verdict.hold, hash, verified(pos.verdict.hold, { recheckAt: dueAt, ...pos.verdict.detail }));
    return settle("waiting", { event: "wait", dueAt });
  }
  if (held) await waitVerify(held.hold, hash, verified(held.hold, { recheckAt, ...(held.detail ?? {}) }));
  else await step("verify", attempt, "verify", "done", { factsHash: hash, detail: verified(null, pos?.live ? { positionNow: pos.live } : {}) });

  // ORC-W1 (D-ORC62, D-ORC68): past every rail, a worker takes the turn; `planned` is its fallback rule (D-ORC54).
  // RW-R5: unless the facts already decide the act (`skipTurn`) — then the code rule acts and no model is woken.
  if (pb.worker && !held && !pb.worker.skipTurn?.(read.facts, run)) {
    const cf = { hash, stored, facts: read.facts };
    const t = await runTurn(d, { run, pb, cycle, attempt, read, codePlan: planned, now, act: (a) => actOne(d, run, pb, a, cycle, cf, now) });
    if (t.kind === "settled") return settle(t.verdict, t.settle, t.cancel ?? null);
  }
  for (const a of planned) {
    const s = suppressed.get(a.stepKey);
    if (s) {
      await deferSuppressed(d, run, pb, a, cycle, s.hold, recheckAt);
      continue;
    }
    const r = await actOne(d, run, pb, a, cycle, { hash, stored, facts: read.facts }, now);
    if (r !== "next") return settle(r.verdict, r.settle, r.cancel ?? null);
  }

  // A suppression spends no attempt: no `wait` step, so the same cycle (and the same action keys) is asked again.
  if (held) return settle("waiting", { event: "wait", dueAt: recheckAt });
  const dueAt = minutesFrom(now, c.recheckAfterMin);
  await step("wait", cycle, "wait", "done", { detail: { dueAt } });
  return settle("waiting", { event: "wait", dueAt });
}

/** A suppressed action the run already decided — deferred, or confirmed and waiting — waits with the hold (D-ORC38). */
async function deferSuppressed(d: OpsRunnerDeps, run: OpsRunRow, pb: AnyPlaybookRuntime, a: OpsPlannedAction, cycle: number, hold: string, until: string): Promise<void> {
  const prior = await d.store.readStep(run.org_id, run, a.stepKey, cycle);
  if (!prior?.actionId) return; // not decided yet: the verify step carries the hold, and nothing is opened
  const action = await d.store.readAction(run.org_id, prior.actionId);
  if (action?.status !== "pending") return;
  const status = await d.store.deferAction(run.org_id, prior.actionId, until, hold, opsDeferredMaxMin(pb.contract));
  if (status === "expired") await auditAction(d, run, prior.actionId, status, { capability: a.capability, why: hold });
}

export type ActResult = "next" | { verdict: OpsRunVerdict; settle: OpsSettle; cancel?: string };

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
  if (!contract || !c.actions.includes(a.capability)) return { verdict: "failed", settle: { event: "fail", reason: `action "${a.capability}" is not declared by ${c.key} or not in the registry` }, cancel: "undeclared_action" };

  // Unreadable right before an action: the action does not run and the run waits, never cancels (see the top).
  const sw = await readSwitchesOrNull(d, run, c.key);
  if (!sw) return { verdict: "waiting", settle: { event: "wait", dueAt: minutesFrom(now, SWITCH_UNREADABLE_RECHECK_MIN) } };
  const orgMode = orgPlaybookMode(sw.playbookMode, sw.orgCap);
  const mode = effectiveMode({
    globalDisabled: sw.globalDisabled,
    orgMode,
    pilotVehicleIds: sw.pilotVehicleIds,
    holdoutVehicleIds: sw.holdoutVehicleIds,
    pilotAll: sw.pilotAll,
    vehicleId: a.pilotVehicleId === undefined ? run.vehicle_id : a.pilotVehicleId,
    actionRisk: contract.risk,
    driverFacing: a.driverId !== null,
  });
  const principal = policyPrincipal(c.key);
  const record = (outcome: OpsStepOutcome, extra: { holdReason?: string; actionId?: string; why?: string; wouldStop?: string | null; target?: Readonly<Record<string, string | null>> } = {}) =>
    d.store.recordStep({
      orgId: run.org_id, run, stepKey: a.stepKey, attempt: cycle, kind: "act", outcome, mode, principal, factsHash: cf.hash,
      holdReason: extra.holdReason ?? null, actionId: extra.actionId ?? null,
      detail: { playbook: c.key, capability: a.capability, driverId: a.driverId, ...(extra.why ? { why: extra.why } : {}), ...("wouldStop" in extra ? { wouldStop: extra.wouldStop } : {}), ...(extra.target ? { target: extra.target } : {}), ...cf.stored },
    });

  // Read immediately before the action: a switch thrown between two actions stops the second (D-ORC11).
  if (mode === "off") {
    await record("skipped", { why: KILL_SWITCH });
    return { verdict: "cancelled", settle: { event: "cancel", reason: KILL_SWITCH }, cancel: KILL_SWITCH };
  }

  const limits: OpsLimits = { ...c.limits, ...(sw.limits ?? {}) };
  const send: SendContext = { pb, facts: cf.facts, limits, now };
  const prior = await d.store.readStep(run.org_id, run, a.stepKey, cycle);
  if (prior) return resumeAction(d, run, a, contract, { mode, orgMode }, prior, cycle, send);

  const today = await actsToday(d, run, c.key, mode, a.driverId, now);
  const limit = limitHit(limits, today.org, today.driver);
  if (limit) {
    await record("held", { holdReason: limit });
    // D-ORC11 + D-ORC40: "a breach holds and opens one case" — the engine's own, in every mode but off.
    await openEngineCase(d, run, pb, { kind: "limit_breach", attempt: cycle, severity: "high", subjectKey: c.key, why: { limit, capability: a.capability } }, now);
    return { verdict: "held", settle: { event: "hold", reason: limit }, cancel: limit };
  }

  if (mode === "watch") {
    // Watch (Shadow): what it WOULD do, nothing opened or sent — with what the executor's own doors would have
    // said (D-ORC110), so Shadow measures `on`'s policy and not a shorter one.
    // D-ORC118: and WHERE it would have gone (`target`: the driver and number the text would have reached), so the
    // wrong-fact check compares the would-be text with the records at that moment.
    const shadow = await shadowStop(d, run, a, contract, opsIdempotencyKey(run.id, a.stepKey, cycle));
    await record("would_act", { wouldStop: shadow.wouldStop, ...(shadow.target ? { target: shadow.target } : {}) });
    return "next";
  }
  if (!d.executors[a.capability]) {
    await record("held", { holdReason: "no_executor" });
    return { verdict: "held", settle: { event: "hold", reason: `no_executor: ${a.capability}` }, cancel: "no_executor" };
  }
  const opened = await d.store.openAction({ orgId: run.org_id, run, stepKey: a.stepKey, attempt: cycle, capability: a.capability, principal, request: a.request });
  // D-ORC39 / D-ORC40: confirm waits for a person only when the action asks for one ON THE DESK. An approval-`none`
  // action — a case, which IS the human checkpoint — runs in confirm as in act; so does a `record_approval` one
  // (D-RW41), whose person approved its record on that record's page and whose executor refuses unless it can prove
  // it. The ceiling still holds such an action at confirm: it never runs in act.
  if (mode === "confirm" && needsDeskConfirm(contract)) {
    await record("awaiting_confirm", { actionId: opened.actionId });
    return { verdict: "awaiting_confirm", settle: { event: "request_confirm" } };
  }
  await record("acted", { actionId: opened.actionId });
  return execute(d, run, a, contract, mode, opened.actionId, null, cycle, send);
}

/** What a send needs beyond the action: its playbook, this cycle's facts and the limits read for it. */
interface SendContext {
  pb: AnyPlaybookRuntime;
  facts: unknown;
  limits: OpsLimits;
  now: Date;
}

/** The step a confirmed action's run writes when it acts on the approval (D-ORC39): its own key, so it never collides with the decision's. */
const confirmedStepKey = (stepKey: string) => `confirmed_${stepKey}`.slice(0, 63);

/**
 * The step for this key was already written — by this cycle before a crash, before a person confirmed, or before
 * the executor deferred it. Nothing is decided again; only an action that provably never went out may run, and
 * only on THIS cycle's facts, which the gate has just passed (D-ORC38's re-check before a deferred send).
 */
async function resumeAction(d: OpsRunnerDeps, run: OpsRunRow, a: OpsPlannedAction, contract: ActionContract, modes: { mode: OpsMode; orgMode: OpsMode }, prior: { outcome: OpsStepOutcome; actionId: string | null }, cycle: number, send: SendContext): Promise<ActResult> {
  const { mode } = modes;
  if (!prior.actionId) return "next"; // would_act, held or skipped: decided, recorded, done
  const action = await d.store.readAction(run.org_id, prior.actionId);
  if (!action) return { verdict: "failed", settle: { event: "fail", reason: `step names action ${prior.actionId}, which does not exist` } };
  if (action.status === "sent") {
    // Marked sent, then the process died: the call may have reached the vendor. Never resent (D-ORC15).
    await d.store.actionTransition(run.org_id, prior.actionId, "mark_unverified", null, "runner restarted mid-call");
    return "next";
  }
  if (action.status !== "pending") return "next";
  if (mode === "watch") {
    // Lowered since the decision: the decision no longer has the mode it was made under. `mode` is `effectiveMode`
    // over the switches `actOne` read for THIS action — the derivation a fresh action gets, never a copy of its
    // rules — so every way down counts: the owner, the org cap, the breaker (0703 `ops_trip_breaker`), and the
    // truck moved to the holdout or off the pilot (audit 2026-12-03, defect 1). The reason names which: the
    // playbook's own mode, or only this vehicle's. Cancelled, the action can no longer be confirmed (0701 takes a
    // `pending` one only). Its holdout, pilot, cap and breaker variants beside it, in runner.lowered.test.ts:
    // "an action confirmed after the check was lowered to watch is cancelled, not sent".
    const byPlaybook = OPS_MODE_RANK[modes.orgMode] <= OPS_MODE_RANK.watch;
    const why = byPlaybook ? `cancelled: the mode fell to watch (the check is in ${modes.orgMode})` : "cancelled: the mode fell to watch for this vehicle (holdout, or not on the pilot list)";
    const status = await d.store.actionTransition(run.org_id, prior.actionId, "cancel", null, why);
    await auditAction(d, run, prior.actionId, status, { capability: a.capability, why: "mode_lowered", lowered: byPlaybook ? "playbook" : "vehicle", playbookMode: modes.orgMode, vehicleId: run.vehicle_id, approvedBy: action.approvedBy });
    return "next";
  }
  // The same predicate as the hold above (D-RW41): a record-approved action resumed in confirm runs, it is not
  // re-held for a desk confirm that the desk will refuse to give.
  if (action.approvedBy === null && mode !== "act" && needsDeskConfirm(contract)) return { verdict: "awaiting_confirm", settle: { event: "request_confirm" } };
  if (action.approvedBy !== null) {
    const r = await actOnApproval(d, run, a, prior.actionId, action.approvedBy, mode, cycle, send);
    if (r !== "next") return r;
  }
  return execute(d, run, a, contract, mode, prior.actionId, action.approvedBy, cycle, send);
}

/**
 * D-ORC39: a confirmed action is an act. The limits are asked again as it runs — approvals could otherwise add up
 * past one — and its `acted` step names who approved it, so caps, spacing and the record all see it. A replay
 * finds that step and asks nothing twice.
 */
async function actOnApproval(d: OpsRunnerDeps, run: OpsRunRow, a: OpsPlannedAction, actionId: string, approvedBy: string, mode: OpsMode, cycle: number, send: SendContext): Promise<ActResult> {
  const c = send.pb.contract;
  const key = confirmedStepKey(a.stepKey);
  if (await d.store.readStep(run.org_id, run, key, cycle)) return "next";
  const record = (outcome: OpsStepOutcome, holdReason: string | null = null) =>
    d.store.recordStep({
      orgId: run.org_id, run, stepKey: key, attempt: cycle, kind: "act", outcome, mode, principal: policyPrincipal(c.key), actionId, holdReason,
      detail: { playbook: c.key, capability: a.capability, driverId: a.driverId, approvedBy, decisionStepKey: a.stepKey },
    });
  // Everything counted today except this approval itself, which is one of the pending ones.
  const today = await actsToday(d, run, c.key, mode, a.driverId, send.now);
  const limit = limitHit(send.limits, today.org - 1, today.driver === null ? null : today.driver - 1);
  if (limit) {
    await record("held", limit);
    await openEngineCase(d, run, send.pb, { kind: "limit_breach", attempt: cycle, severity: "high", subjectKey: c.key, why: { limit, capability: a.capability, approvedBy } }, send.now);
    return { verdict: "held", settle: { event: "hold", reason: limit }, cancel: limit };
  }
  await record("acted");
  return "next";
}

/**
 * One call and what it means for the run (D-ORC38): a result is recorded and judged; `deferred` keeps the action
 * pending and the run waits for it; `held` (an opt-out) cancels it and ends the run held with that reason.
 */
async function execute(d: OpsRunnerDeps, run: OpsRunRow, a: OpsPlannedAction, contract: ActionContract, mode: OpsMode, actionId: string, approvedBy: string | null, cycle: number, send: SendContext): Promise<ActResult> {
  const c = send.pb.contract;
  const idempotencyKey = opsIdempotencyKey(run.id, a.stepKey, cycle);
  const { out, status } = await callExecutor(d, run, { capability: a.capability, contract, actionId, idempotencyKey, request: a.request, approvedBy, mode });
  if (out.kind === "deferred") {
    const deferred = await d.store.deferAction(run.org_id, actionId, out.until, out.reason, opsDeferredMaxMin(c));
    if (deferred === "pending") return { verdict: "waiting", settle: { event: "wait", dueAt: out.until } };
    await auditAction(d, run, actionId, deferred, { capability: a.capability, why: out.reason, mode, approvedBy });
    return "next"; // expired: the decision is spent; the run carries on and decides again on its next cycle
  }
  if (out.kind === "held") {
    const cancelled = await d.store.actionTransition(run.org_id, actionId, "cancel", null, `held: ${out.reason}`);
    await auditAction(d, run, actionId, cancelled, { capability: a.capability, why: out.reason, mode, approvedBy });
    await d.store.recordStep({
      orgId: run.org_id, run, stepKey: `held_${a.stepKey}`.slice(0, 63), attempt: cycle, kind: "verify", outcome: "held", holdReason: out.reason,
      principal: policyPrincipal(c.key), actionId, detail: { playbook: c.key, capability: a.capability, driverId: a.driverId },
    });
    return { verdict: "held", settle: { event: "hold", reason: out.reason }, cancel: out.reason };
  }
  // A call that failed reached nobody; anything else may have (`unverified` included), so it is judged.
  if (status !== "failed") await judgeSend(d, run, a, contract, actionId, cycle, send);
  return "next";
}

/**
 * D-ORC33's machine check of one send, the moment it returns: the seven machine kinds over the facts the cycle
 * decided on and the engine's own ledger, recorded as the send's `harm_<step>` step. Harmful → 0703 appends
 * `harm_flagged` and lowers the playbook to `watch` in the same transaction; the next action of this very cycle
 * reads the switches again (D-ORC11) and finds Watch. The urgent engine case is opened from that event by the
 * tick's sweep (runnerRails.ts `openHarmCases`), the same way for a reviewer's flag.
 *
 * A check that throws is logged and the run carries on: the send already happened, and a send with no check is
 * counted `harmUnchecked` by the evidence, which refuses `confirm → act` — the missing record fails closed.
 */
async function judgeSend(d: OpsRunnerDeps, run: OpsRunRow, a: OpsPlannedAction, contract: ActionContract, actionId: string, cycle: number, send: SendContext): Promise<void> {
  const c = send.pb.contract;
  try {
    const since = await d.dayStart(run.org_id, send.now);
    const counted = (n: { acted: number; approvedPending: number }) => n.acted + n.approvedPending;
    const org = counted(await d.store.countActs(run.org_id, c.key, since, null));
    const driver = a.driverId ? counted(await d.store.countActs(run.org_id, c.key, since, a.driverId)) : null;
    const priorSends = await d.store.countSends(run.org_id, run, a.stepKey, cycle, actionId);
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
      // The breaker's own alarm (D-ORC42) reads this line.
      console.error("[ops] harmful send", { orgId: run.org_id, playbook: c.key, version: run.playbook_version, actionId, kinds: check.harmful, demoted: out.demoted });
    }
  } catch (e) {
    console.error("[ops] harm check failed; the send counts as unchecked", { orgId: run.org_id, playbook: c.key, actionId, error: e instanceof Error ? e.message : String(e) });
  }
}
