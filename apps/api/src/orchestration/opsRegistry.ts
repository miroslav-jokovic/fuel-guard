// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). What the orchestrator's runner runs
// (OPERATIONS-ORCHESTRATOR-PLAN ORC-K3): the playbooks (lane P) and, per capability, the collector's executor
// (lane M). ONE line each when a lane ships one; the runner loads exactly these.
//
// ORC-P1 adds the first playbook, `idling`, in Watch. ORC-P2 registers lane M's two driver channels, so a mode
// above Watch prepares (confirm) or sends (act) — which only the owner's promotion through ORC-K4 sets. In Watch
// an executor is never reached: the runner records what it WOULD send and stops there (runner.ts `actOne`).
// ORC-K6 registers lane C's `followups.open_case` (the engine's own cases open through it, D-ORC40) and hands the
// runner its rails (opsRails.ts: D-ORC35's suppression, D-ORC38's deferral reader).
import { dayRangeInstants, todayInZone } from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import type { Router } from "express";
import { opsRouter, startOpsRunner, supabaseOpsStore, type AnyPlaybookRuntime, type OpsActionExecutor } from "../modules/ops/index.js";
import { openCaseExecutor, startFollowUpLadderScheduler } from "../modules/followups/index.js";
import { orgTimezone } from "../modules/org/index.js";
import { opsRails } from "./opsRails.js";
import { driverMessageExecutors } from "./playbooks/executors.js";
import { idlingRuntime, idlingWorldReader } from "./playbooks/idling/index.js";

/** The playbooks the runner loads. A function of env because a playbook's facts are read through the env's clients. */
export function opsPlaybooks(env: Env): readonly AnyPlaybookRuntime[] {
  const admin = getSupabaseAdmin(env);
  return [
    idlingRuntime(idlingWorldReader(admin, env, supabaseOpsStore(admin))) as AnyPlaybookRuntime, // ORC-P1, Watch
  ];
}

/** The capability executors the runner calls. A function of env, as the playbooks are: each reaches its clients. */
export function opsExecutors(env: Env): Readonly<Record<string, OpsActionExecutor>> {
  const driver = driverMessageExecutors(env);
  return {
    "followups.open_case": openCaseExecutor(getSupabaseAdmin(env)), // ORC-K6 (lane C's capability, D-ORC40): playbook and engine cases
    "messaging.message_driver": driver["messaging.message_driver"], // ORC-P2 (lane M's action), our driver app
    "messaging.text_driver": driver["messaging.text_driver"], // ORC-P2 (lane M's action), the driver line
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
  startFollowUpLadderScheduler(env, opsPlaybooks(env).map((p) => p.contract));
}

/**
 * `/api/ops` — the settings, promotion and confirmation API (ORC-K4b), handed the declarations of the
 * playbooks the runner loads, for the reason the ladder is: one list, so a playbook has settings exactly
 * when it has runs. Built on first use, not at boot, so serving a request is what reads the env's clients.
 */
export function opsSettingsRouter(env: Env): Router {
  let contracts: AnyPlaybookRuntime["contract"][] | null = null;
  return opsRouter({ contracts: () => (contracts ??= opsPlaybooks(env).map((p) => p.contract)), timezone: (orgId) => orgTimezone(getSupabaseAdmin(env), orgId) });
}
