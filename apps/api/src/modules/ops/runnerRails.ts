// The engine rails around the runner's cycle (OPERATIONS-ORCHESTRATOR-PLAN §4b; ORC-K6): the executor call
// every action and engine case shares (D-ORC39's principal), the engine's own cases (D-ORC40), the cancellation
// of what a run still holds (D-ORC38) and the suppression asked before every driver-facing action (D-ORC35).
// Beside runner.ts so the cycle stays readable and inside the file budget.
import {
  ACTION_REGISTRY,
  actionReachesDriver,
  harmCheckStepKey,
  orgPlaybookMode,
  policyPrincipal,
  type ActionContract,
  type FollowUpEngineCaseKind,
  type FollowUpSeverity,
  type OpsActionStatus,
  type OpsLimits,
  type OpsMode,
} from "@silvicom/shared";
import type { OpsRunnerDeps } from "./runner.js";
import type { AnyPlaybookRuntime, OpsExecution, OpsPlannedAction, OpsShadowAnswer, OpsSuppression } from "./runtime.js";
import type { OpsRunRow, OpsSwitches } from "./store.js";

/** The capability engine cases open through (D-ORC40): lane C's `followups.open_case`, never `openOrAttachCase`. */
export const OPEN_CASE = "followups.open_case";

/**
 * Who an executor is told is acting (D-ORC39): `policy:<key>@<version>`. The `ops_actions` and step rows keep
 * `policy:<key>` (0691's CHECK); the version is on the run, so the pair is never ambiguous there, but the
 * communication row and the audit row an executor writes have no run to read it from.
 */
export const executionPrincipal = (run: OpsRunRow): string => `${policyPrincipal(run.playbook_key)}@${run.playbook_version}`;

/**
 * Marks the action sent, calls its executor with the principal, and records what came back — the one path every
 * outside call takes. A `deferred` or `held` answer is returned for the caller to record: they say nothing went
 * out, and what that means for the run is the caller's (runner.ts `execute`). An error carrying a deferral (lane
 * M's governor) is a deferral, not an unknown outcome.
 */
export async function callExecutor(
  d: OpsRunnerDeps,
  run: OpsRunRow,
  call: { capability: string; contract: ActionContract; actionId: string; idempotencyKey: string; request: Record<string, unknown>; approvedBy: string | null; mode: string },
): Promise<{ out: OpsExecution; status: OpsActionStatus | null }> {
  const executor = d.executors[call.capability]!;
  // BEFORE the call: from here a crash means "maybe sent", which is reconciled, never retried.
  await d.store.actionTransition(run.org_id, call.actionId, "mark_sent");
  let out: OpsExecution;
  try {
    out = await withTimeout(
      executor.execute({ orgId: run.org_id, actionId: call.actionId, idempotencyKey: call.idempotencyKey, request: call.request, principal: executionPrincipal(run), approvedBy: call.approvedBy }),
      call.contract.timeoutMs,
    );
  } catch (e) {
    const deferral = d.deferralOf?.(e) ?? null;
    out = deferral ? { kind: "deferred", until: deferral.until, reason: deferral.reason } : { kind: "unknown", error: e instanceof Error ? e.message : String(e) };
  }
  countCall(d, call.capability, out);
  if (out.kind === "deferred" || out.kind === "held") return { out, status: null };
  const status =
    out.kind === "succeeded"
      ? await d.store.actionTransition(run.org_id, call.actionId, "succeed", out.result)
      : out.kind === "failed"
        ? await d.store.actionTransition(run.org_id, call.actionId, "fail", null, out.error)
        : await d.store.actionTransition(run.org_id, call.actionId, "mark_unverified", null, out.error);
  await auditAction(d, run, call.actionId, status, { capability: call.capability, mode: call.mode, approvedBy: call.approvedBy });
  return { out, status };
}

/** D-ORC42: every call counted; `failed` and `unknown` are the errors, a deferral or an opt-out is not. */
function countCall(d: OpsRunnerDeps, capability: string, out: OpsExecution): void {
  const m = d.metrics;
  if (!m) return;
  m.executorCalls++;
  if (out.kind === "deferred") m.deferred++;
  if (out.kind === "failed" || out.kind === "unknown") {
    m.executorErrors++;
    m.executorErrorsBy[capability] = (m.executorErrorsBy[capability] ?? 0) + 1;
  }
}

/** The policy acted, not a person: actor null, principal named with its version (AI-NATIVE §10, D-ORC39). */
export async function auditAction(d: OpsRunnerDeps, run: OpsRunRow, actionId: string, status: OpsActionStatus, meta: Record<string, unknown>): Promise<void> {
  await d.audit({
    orgId: run.org_id,
    actorId: null,
    action: `ops.action.${status}`,
    entity: "ops_action",
    entityId: actionId,
    meta: { principal: executionPrincipal(run), playbook: run.playbook_key, playbookVersion: run.playbook_version, runId: run.id, ...meta },
  });
}

/**
 * D-ORC38: whatever the run still holds — an action deferred, or confirmed and not yet run — is cancelled when
 * the run's gate now holds, its mode fell, or it ends. Nothing is sent on a decision the facts no longer support.
 */
export async function cancelPending(d: OpsRunnerDeps, run: OpsRunRow, why: string): Promise<void> {
  for (const id of await d.store.pendingActions(run.org_id, run)) {
    const status = await d.store.actionTransition(run.org_id, id, "cancel", null, `cancelled: ${why}`.slice(0, 1000));
    await auditAction(d, run, id, status, { why });
  }
}

/**
 * D-ORC35: the suppression of each planned DRIVER-FACING action, by step key. An action that reaches no driver —
 * an office case — is never suppressed (D-ORC10: urgent office cases still open). Asked once per subject: every
 * action to the same driver on the same truck shares the answer.
 */
export async function suppressionFor(d: OpsRunnerDeps, run: OpsRunRow, planned: readonly OpsPlannedAction[], now: Date, dutyUsed: string | null = null): Promise<Map<string, OpsSuppression>> {
  const registry = d.registry ?? ACTION_REGISTRY;
  const out = new Map<string, OpsSuppression>();
  const asked = new Map<string, OpsSuppression | null>();
  for (const a of planned) {
    const contract = registry[a.capability];
    // An action missing from the registry is refused by actOne; only a declared driver-facing one is asked about.
    if (!contract || !actionReachesDriver(contract)) continue;
    const key = `${run.vehicle_id ?? ""}|${a.driverId ?? ""}`;
    if (!asked.has(key)) asked.set(key, (await d.suppression?.(run.org_id, { vehicleId: run.vehicle_id, driverId: a.driverId, dutyUsed }, now)) ?? null);
    const s = asked.get(key);
    if (s) out.set(a.stepKey, s);
  }
  return out;
}

export interface EngineCase {
  kind: FollowUpEngineCaseKind;
  /** The action key's attempt: the cycle for a limit breach, the flagged action's for a harm. */
  attempt: number;
  severity: FollowUpSeverity;
  /** The case's subject: the playbook itself, or the fact source for `connector_stale` (0695 `connector`). */
  subjectKey: string;
  /** The subject in words on the desk (a feed's label, D-ORC36); the key when absent. */
  subjectName?: string;
  why: Record<string, unknown>;
}

/**
 * Opens one of the engine's own cases (D-ORC40) through `followups.open_case`: one per org × playbook × kind,
 * deduped by the desk (D-ORC8, rule key `play:<key>:<kind>`), in every mode but `off`, because it reports on
 * the engine itself. Idempotent per run × kind × attempt (the action key), so a replayed tick opens nothing twice.
 *
 * A case reaches no driver, so the seven machine harm kinds have nothing to judge: its harm check is recorded
 * clean on purpose, or 0703's evidence would count it as an UNCHECKED send and refuse every promotion.
 */
export async function openEngineCase(d: OpsRunnerDeps, run: OpsRunRow, pb: AnyPlaybookRuntime, ec: EngineCase, now: Date): Promise<"opened" | "skipped"> {
  const c = pb.contract;
  const registry = d.registry ?? ACTION_REGISTRY;
  const contract = registry[OPEN_CASE];
  const sw = await readSwitchesOrNull(d, run, c.key);
  if (!sw) return "skipped"; // unreadable: the case is asked for again on the next claim, never on a guess
  const mode = orgPlaybookMode(sw.playbookMode, sw.orgCap);
  if (sw.globalDisabled || mode === "off") return "skipped";
  if (!contract || !d.executors[OPEN_CASE]) {
    console.error("[ops] an engine case could not be opened: followups.open_case is not registered", { orgId: run.org_id, playbook: c.key, kind: ec.kind });
    return "skipped";
  }
  const stepKey = `case_${ec.kind}`;
  const principal = policyPrincipal(c.key);
  const request = {
    playbookKey: c.key, engineCase: ec.kind, category: c.caseCategory, severity: ec.severity, subjectKind: "connector",
    subjectKey: ec.subjectKey, subjectName: ec.subjectName ?? ec.subjectKey, source: null, runId: run.id, at: now.toISOString(), windowDays: 1,
  };
  const opened = await d.store.openAction({ orgId: run.org_id, run, stepKey, attempt: ec.attempt, capability: OPEN_CASE, principal, request });
  await d.store.recordStep({
    orgId: run.org_id, run, stepKey, attempt: ec.attempt, kind: "case", outcome: "acted", mode, principal, actionId: opened.actionId,
    detail: { playbook: c.key, capability: OPEN_CASE, engineCase: ec.kind, ...ec.why },
  });
  if (opened.status !== "pending") return "skipped"; // a replay: this case was already asked for
  const { status } = await callExecutor(d, run, { capability: OPEN_CASE, contract, actionId: opened.actionId, idempotencyKey: `run:${run.id}:${stepKey}:${ec.attempt}`, request, approvedBy: null, mode });
  if (status !== null && status !== "failed") {
    await d.store.recordHarmCheck({ orgId: run.org_id, run, actionId: opened.actionId, stepKey: harmCheckStepKey(stepKey), attempt: ec.attempt, principal, harmful: [], unchecked: [] });
  }
  return "opened";
}

/** How far back the tick looks for a harm with no case: a day covers any outage the runner itself survives. */
export const HARM_CASE_LOOKBACK_MS = 24 * 60 * 60_000;

/**
 * D-ORC33 + D-ORC40: each harmful send — flagged by the machine check or by a reviewer, both write 0703's
 * `harm_flagged` — gets ONE urgent engine case: `breaker_tripped` when that harm lowered the playbook to Watch,
 * `harmful_send` when it found it there already. Swept by the tick, so a reviewer's flag (written by the review
 * route, which holds no executor) is opened exactly like the machine's.
 */
export async function openHarmCases(d: OpsRunnerDeps, now: Date): Promise<number> {
  let opened = 0;
  for (const due of await d.store.harmCasesDue(new Date(now.getTime() - HARM_CASE_LOOKBACK_MS).toISOString())) {
    const pb = d.playbooks.get(due.run.playbook_key);
    if (!pb) continue;
    const r = await openEngineCase(d, due.run, pb, { kind: due.kind, attempt: due.attempt, severity: "urgent", subjectKey: pb.contract.key, why: { actionId: due.actionId, flaggedAt: due.flaggedAt } }, now);
    if (r === "opened") opened++;
  }
  return opened;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
}

/**
 * D-ORC110: what a Shadow action would have met at the executor — the reason its own doors would have stopped it,
 * `unchecked` when a driver-facing executor cannot say, or null when it would have gone. Recorded on the
 * `would_act` step as `wouldStop`, so Shadow's record reads as `on`'s would have — with `target`, where it would
 * have gone, when the executor says (D-ORC118). A precheck that throws is `unchecked` too: Shadow measures, it never
 * fails a run.
 */
export async function shadowStop(d: OpsRunnerDeps, run: OpsRunRow, a: OpsPlannedAction, contract: ActionContract, idempotencyKey: string): Promise<OpsShadowAnswer | { wouldStop: string | null; target?: undefined }> {
  const ex = d.executors[a.capability];
  if (!ex) return { wouldStop: "no_executor" };
  if (!ex.precheck) return { wouldStop: actionReachesDriver(contract) ? "unchecked" : null };
  try {
    const r = await ex.precheck({ orgId: run.org_id, actionId: "shadow", idempotencyKey, request: a.request, principal: policyPrincipal(run.playbook_key), approvedBy: null });
    return r !== null && typeof r === "object" ? r : { wouldStop: r };
  } catch (e) {
    console.warn("[ops] shadow precheck failed; recorded unchecked", { orgId: run.org_id, capability: a.capability, error: e instanceof Error ? e.message : String(e) });
    return { wouldStop: "unchecked" };
  }
}

/**
 * A switch that cannot be READ is not a switch that is off (audit 2026-12-04, should-fix): one failed read used to
 * cancel every run the tick claimed, and their detectors then opened new runs under new keys. Now nothing acts — the
 * failed read still reads as disabled — and the run waits this long and reads again.
 */
export const SWITCH_UNREADABLE_RECHECK_MIN = 2;

/** The switches, or null when they could not be read (an error, or `ops.disabled` unreadable). Never throws. */
export async function readSwitchesOrNull(d: OpsRunnerDeps, run: OpsRunRow, key: string): Promise<OpsSwitches | null> {
  try {
    const sw = await d.store.readSwitches(run.org_id, key);
    if (!sw.unreadable) return sw;
  } catch (e) {
    console.error("[ops] switch read failed; the run holds and rechecks", { orgId: run.org_id, playbook: key, error: e instanceof Error ? e.message : String(e) });
  }
  return null;
}

/** The D-ORC11 limit an action would break now, or null. */
export function limitHit(limits: OpsLimits, org: number, driver: number | null): "org_limit" | "driver_limit" | null {
  return org >= limits.perOrgPerDay ? "org_limit" : driver !== null && driver >= limits.perDriverPerDay ? "driver_limit" : null;
}

/**
 * Today's acts as the limits count them (D-ORC39): in Watch what it WOULD have done; above it every `acted` step
 * and every prepared action still pending — so `confirm` can never prepare, nor a person approve, past a limit.
 */
export async function actsToday(d: OpsRunnerDeps, run: OpsRunRow, playbookKey: string, mode: OpsMode, driverId: string | null, now: Date): Promise<{ org: number; driver: number | null }> {
  const since = await d.dayStart(run.org_id, now);
  if (mode === "watch") {
    return {
      org: await d.store.countSteps(run.org_id, playbookKey, ["would_act"], since, null),
      driver: driverId ? await d.store.countSteps(run.org_id, playbookKey, ["would_act"], since, driverId) : null,
    };
  }
  const sum = (n: { acted: number; approvedPending: number; unapprovedPending: number }) => n.acted + n.approvedPending + n.unapprovedPending;
  return {
    org: sum(await d.store.countActs(run.org_id, playbookKey, since, null)),
    driver: driverId ? sum(await d.store.countActs(run.org_id, playbookKey, since, driverId)) : null,
  };
}
