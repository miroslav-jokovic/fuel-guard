// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). What the orchestrator's runner runs
// (OPERATIONS-ORCHESTRATOR-PLAN ORC-K3): the playbooks (lane P) and, per capability, the collector's executor
// (lane M). ONE line each when a lane ships one; the runner loads exactly these.
//
// ORC-P1 adds the first playbook, `idling`, in Watch: a run records what it WOULD send. Lane M's
// `messaging.notify_driver` executor is registered below, so Shadow asks its doors by precheck (D-ORC110) and a
// mode above Watch sends through it — the mode, not a missing executor, is what keeps it from sending today.
// ORC-K6 registers lane C's `followups.open_case` (the engine's own cases open through it, D-ORC40) and hands the
// runner its rails (opsRails.ts: D-ORC35's suppression, D-ORC38's deferral reader).
import { dayRangeInstants, idlingWorkerCard, todayInZone } from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import type { Router } from "express";
import { opsRouter, startOpsRunner, supabaseOpsStore, type AnyPlaybookRuntime, type OpsActionExecutor } from "../modules/ops/index.js";
import { openCaseExecutor, startFollowUpLadderScheduler } from "../modules/followups/index.js";
import { orgTimezone } from "../modules/org/index.js";
import { startBriefingScheduler, type BriefingWorker } from "../modules/insights/index.js";
import { notifyDriverExecutorFor } from "./notifyDriverExecutor.js";
import { opsRails } from "./opsRails.js";
import { gatherIdlingWorkerFacts, idlingEscalationTarget, idlingRuntime, idlingWorker, idlingWorldReader, readIdlingShadowComparison } from "./playbooks/idling/index.js";
import { tiresRuntime, tiresWorldReader, trailerTiresRuntime, trailerTiresWorldReader } from "./playbooks/tires/index.js";
import { callDriverExecutor } from "./voiceRails.js";
import { readRepairWorkOrderState } from "../modules/maintenance/index.js";
import { FLEETPAL_OPEN_WORK_ORDER_ACTION, attachRepairBillAction, chooseBreakdownShopAction, draftRepairWorkOrderAction, proposeBreakdownIssueAction, sendBreakdownDriverAction, closeBreakdownOnCompletionAction, reopenBreakdownAction } from "@silvicom/shared";
import { fleetpalIssueExecutor, fleetpalWriteExecutors } from "./fleetpalWriteExecutor.js";
import { fleetpalIssueDeps, fleetpalWriteDeps } from "./fleetpalWritePorts.js";
import { repairWorkOrdersRuntime } from "./playbooks/repairWorkOrders/index.js";
import { repairBillsDeps, repairBillsRuntime } from "./playbooks/repairBills/index.js";
import { chooseBreakdownShopExecutor, closeBreakdownOnCompletionExecutor, proposeBreakdownIssueExecutor, readRepairsShadowComparison, repairsRuntimeFor, sendBreakdownDriverExecutor } from "./playbooks/repairs/index.js";
import { reopenBreakdownExecutor, repairsCheckbackRuntimeFor } from "./playbooks/repairsCheckback/index.js";
import { draftRepairWorkOrderExecutor } from "./repairWorkOrderDraftExecutor.js";
import { attachRepairBillExecutor } from "./repairWorkOrderAttachBillExecutor.js";

/** The playbooks the runner loads. A function of env because a playbook's facts are read through the env's clients. */
export function opsPlaybooks(env: Env): readonly AnyPlaybookRuntime[] {
  const admin = getSupabaseAdmin(env);
  const store = supabaseOpsStore(admin);
  return [
    // ORC-P1, Watch; ORC-I1: with its worker. The worker wakes only past every rail (D-ORC68) and only with an
    // ANTHROPIC_API_KEY on the host; without one every turn falls back to the code rule (D-ORC54). Its messages are
    // recorded as `would_act` until the playbook's mode is raised (D-ORC11) — IDLE-TEXTS stays the system of record.
    idlingRuntime(
      idlingWorldReader(admin, env, store),
      idlingWorker((orgId, s, now) => gatherIdlingWorkerFacts(admin, orgId, s, now)),
    ) as AnyPlaybookRuntime,
    // ORC-T1 (D-ORC85, D-ORC89): truck tires on their factory TPMS, trailers on the ATIS lamp — the code rule alone,
    // with no worker yet: a worker joins with its prompt and the recordings `lint:agent-fixtures` then requires (T1
    // slice 3). A playbook with no settings row is in Shadow (`watch`), so these record what they would send.
    tiresRuntime(tiresWorldReader(admin, store)) as AnyPlaybookRuntime,
    trailerTiresRuntime(trailerTiresWorldReader(admin, store)) as AnyPlaybookRuntime,
    // RW-W4 + RW-F1w (D-RW31, D-RW51): an approved 360 repair work order reaches FleetPal. Its runs are started by
    // `repairSweeps.ts`; with no settings row it is in Watch, so Shadow asks lane F's precheck — the same approval
    // proof `on` asks (D-ORC110, D-RW41) — and records what it would write. Nothing is sent before RW-F0.
    repairWorkOrdersRuntime((orgId, id) => readRepairWorkOrderState(admin, orgId, id)) as AnyPlaybookRuntime,
    // RW-B4 + RW-B4w (D-RW48): a repair bill from the bills mailbox, read, matched and handed to a person. Its runs are
    // started by `repairSweeps.ts`; Shadow by default. Its one action is `followups.open_case`, registered above.
    repairBillsRuntime(repairBillsDeps(admin)) as AnyPlaybookRuntime,
    // RW-R3 (MAIN, 2026-12-11): the road worker, over a unit's breakdown case. Its runs are started by the warning
    // desk's pass, only for an org with `roadrepair` on (D-RW18); with no settings row it is in Shadow, so it records
    // what it would tell the driver or hand off. No worker yet: the code rule alone until the labelled replay's
    // recordings exist (D-RW13) — then `repairsRuntimeFor(admin, env, true)`.
    repairsRuntimeFor(admin, env) as AnyPlaybookRuntime,
    // RW-R5 slice 2 (D-RW85): the driver's check-back a day after a repair; a code rule, no worker.
    repairsCheckbackRuntimeFor(admin) as AnyPlaybookRuntime,
  ];
}

/** The capability executors the runner calls. A function of env, as the playbooks are: each reaches its clients. */
export function opsExecutors(env: Env): Readonly<Record<string, OpsActionExecutor>> {
  const admin = getSupabaseAdmin(env);
  return {
    "followups.open_case": openCaseExecutor(admin), // ORC-K6 (lane C's capability, D-ORC40): playbook and engine cases
    "messaging.notify_driver": notifyDriverExecutorFor(env), // lane M (D-ORC65, D-ORC110): app + text together; Shadow asks its doors by precheck
    "messaging.call_driver": callDriverExecutor(env), // ORC-V1 (lane V, D-ORC75): Shadow only — it rings the office test phone
    // RW-F1w (D-RW51): lane F's one declared FleetPal action. The other `fleetpal.*` executors stay unregistered until
    // their actions are in ACTION_REGISTRY.
    [FLEETPAL_OPEN_WORK_ORDER_ACTION]: fleetpalWriteExecutors(fleetpalWriteDeps(admin, env))[FLEETPAL_OPEN_WORK_ORDER_ACTION],
    // D-RW55 (lane R's R#6 reader b, PR 3291): an approved "can wait" case files its FleetPal issue. No playbook
    // declares it yet (RW-R3b's propose side does), so nothing calls it; Shadow only ever asks its precheck.
    "fleetpal.create_issue": fleetpalIssueExecutor(fleetpalIssueDeps(admin, env)),
    // RW-R3b (lane R, D-RW55): the road worker proposes a "can wait" case's FleetPal issue; a person approves it before
    // `fleetpal.create_issue` writes anything. The proposal is an event on our own case (0753).
    [proposeBreakdownIssueAction.key]: proposeBreakdownIssueExecutor(admin),
    // RW-R4 (lane R, D-RW77): on shop_now the road worker chooses a shop from repair search's list (0772's policy door);
    // the 360 draft beside it is lane W's executor below, and the driver waits for a person's approval (D-RW78).
    [chooseBreakdownShopAction.key]: chooseBreakdownShopExecutor(admin),
    // RW-R4 (lane R, D-RW78): after a person approved the order at the chosen shop, the road worker records the driver
    // sent (0772 checks the approval itself).
    [sendBreakdownDriverAction.key]: sendBreakdownDriverExecutor(admin),
    // RW-R5 slice 1 (lane R, orders-v 18): the code rule closes a case once its 360 order completed (0774).
    [closeBreakdownOnCompletionAction.key]: closeBreakdownOnCompletionExecutor(admin),
    // RW-R5 slice 2: the check-back's reopen on a driver's NO (D-RW85).
    [reopenBreakdownAction.key]: reopenBreakdownExecutor(admin),
    // D-RW50 (lane W, PR 3180): a worker drafts a 360 order that itself waits for a person's approval.
    [draftRepairWorkOrderAction.key]: draftRepairWorkOrderExecutor(admin),
    // D-RW53 (lane W, PR 3219): a worker puts a shop's bill on an approved 360 order; an over-amount bill sends the
    // order back for approval in the SQL itself (0737 `bill_attached`). Lane B's playbook plans it in its follow-up.
    [attachRepairBillAction.key]: attachRepairBillExecutor(admin),
  };
}

/** The scheduler entry (schedulers.ts, lane `general`). Limits count the CARRIER's day, never the UTC day. */
export function startOrchestrator(env: Env): void {
  startOpsRunner(env, {
    playbooks: opsPlaybooks(env),
    executors: opsExecutors(env),
    ...opsRails(env), // ORC-K6: D-ORC35's suppression, D-ORC38's deferral reader, D-ORC36's source freshness
    dayStart: async (orgId, now) => {
      const zone = await orgTimezone(getSupabaseAdmin(env), orgId);
      const today = todayInZone(now, zone);
      return dayRangeInstants(today, today, zone).start;
    },
  });
}

/**
 * The escalation ladder's scheduler (schedulers.ts, lane `general`; OPERATIONS-ORCHESTRATOR-PLAN D-ORC22,
 * ORC-C3), handed the declarations of the playbooks the runner loads — the one list, so a playbook's ladder
 * exists exactly when its runs do. The runtimes are built here (their world readers cross modules, P1.8),
 * so the ladder's start is here too.
 */
export function startFollowUpLadder(env: Env): void {
  // D-ORC117: idling's case goes to the truck's own dispatcher first (Q-ORC32's `idlingEscalationTarget`).
  startFollowUpLadderScheduler(env, opsPlaybooks(env).map((p) => p.contract), { [idlingWorkerCard.key]: idlingEscalationTarget });
}

/**
 * `/api/ops` — the settings, promotion and confirmation API (ORC-K4b), handed the declarations of the
 * playbooks the runner loads, for the reason the ladder is: one list, so a playbook has settings exactly
 * when it has runs. Built on first use, not at boot, so serving a request is what reads the env's clients.
 */
export function opsSettingsRouter(env: Env): Router {
  let contracts: AnyPlaybookRuntime["contract"][] | null = null;
  let compares: ReturnType<typeof opsShadowComparisons> | null = null;
  return opsRouter({
    contracts: () => (contracts ??= opsPlaybooks(env).map((p) => p.contract)),
    timezone: (orgId) => orgTimezone(getSupabaseAdmin(env), orgId),
    shadowSince: (key) => OPS_SHADOW_COUNTS_FROM[key],
    // D-ORC118: the page's count is stopped by the same wrong-fact reader as the email's (`opsShadowComparisons`).
    shadowWrongFacts: (key, orgId) => {
      const compare = (compares ??= opsShadowComparisons(env))[key];
      return compare ? (start, end) => compare(orgId, start, end).then((c) => c.wrongFacts) : undefined;
    },
  });
}

/**
 * ORC-I2: each worker's Shadow comparison reader — what it would have done, per stop, against what the old rule it
 * replaces did (D-ORC59 (2)). Lane P's, ONE line per playbook when it ships one, beside the playbook it measures; the
 * briefing calls it and copies its answer. A worker without a line here is shown as "no comparison with the old rule
 * yet". Idling's carries D-ORC118's wrong-fact count beside the three figures (`idling/shadowComparison.ts`).
 */
export function opsShadowComparisons(env: Env): Readonly<Record<string, NonNullable<BriefingWorker["compare"]>>> {
  const admin = getSupabaseAdmin(env);
  return {
    idling: (orgId, start, endExclusive) => readIdlingShadowComparison(admin, orgId, start, endExclusive),
    // Q12 (lane R, orders-v 17): the road worker against what a PERSON did with the same case (repairs/shadowReport.ts).
    repairs: (orgId, start, endExclusive) => readRepairsShadowComparison(admin, orgId, start, endExclusive),
  };
}

/**
 * D-ORC111: per worker, the instant the release that put it in Shadow went live on production — what its Shadow days
 * count from (`readShadowDays`). ONE line per worker, written when that release is live, with the evidence beside it;
 * a release is not recorded anywhere the API can read (the running host knows only its own tag), so this is the one
 * place the fact lives. A worker without a line is reported as "not counted yet", never as zero days.
 */
export const OPS_SHADOW_COUNTS_FROM: Readonly<Record<string, string>> = {
  // v2026.12.09.3 (665a8371f): the release carrying PR 3217's act-time fixes — the guard holds unless the duty status
  // the message names is the one the clock and the log say now, and a position is 15 s inside its bound at the check
  // (D-ORC118 (2): the count restarts from the release that fixes the cause; orchestrator-log/2026-12-09-ORC-I2-
  // act-time-facts.md). Live per release run 48358368786: both api containers healthy at 2026-12-09T17:24:11Z.
  // Before it: v2026.12.05 (12-05T12:17:31.926Z), whose days each held wrong facts of those two kinds.
  idling: "2026-12-09T17:24:11.222Z",
};

/**
 * The briefing email's scheduler (schedulers.ts, lane `general`; ORC-R1), handed the runner's AI workers for D-ORC58's
 * figures (ORC-R5) and ORC-I2's Shadow comparison — the one list, so a worker is measured exactly when it has runs, and
 * insights imports no playbook. A playbook without a worker card is the code rule alone: D-ORC58 measures workers, so
 * it is not listed.
 */
export function startOpsBriefings(env: Env): void {
  let workers: BriefingWorker[] | null = null;
  startBriefingScheduler(env, () => (workers ??= briefingWorkers(opsPlaybooks(env), opsShadowComparisons(env))));
}

/** The runner's workers as the briefing reads them: key, name, and the comparison reader registered for it, if any. */
export function briefingWorkers(playbooks: readonly AnyPlaybookRuntime[], compare: Readonly<Record<string, NonNullable<BriefingWorker["compare"]>>>): BriefingWorker[] {
  return playbooks.filter((p) => p.worker).map((p) => {
    const key = p.contract.key;
    return { key, label: p.contract.label, ...(compare[key] ? { compare: compare[key] } : {}), ...(OPS_SHADOW_COUNTS_FROM[key] ? { shadowSince: OPS_SHADOW_COUNTS_FROM[key] } : {}) };
  });
}
