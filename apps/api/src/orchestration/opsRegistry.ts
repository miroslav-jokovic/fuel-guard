// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). What the orchestrator's runner runs
// (OPERATIONS-ORCHESTRATOR-PLAN ORC-K3): the playbooks (lane P) and, per capability, the collector's executor
// (lane M). ONE line each when a lane ships one; the runner loads exactly these.
//
// ORC-P1 adds the first playbook, `idling`, in Watch. ORC-P2 registers lane M's two driver channels, so a mode
// above Watch prepares (confirm) or sends (act) — which only the owner's promotion through ORC-K4 sets. In Watch
// an executor is never reached: the runner records what it WOULD send and stops there (runner.ts `actOne`).
import { dayRangeInstants, todayInZone } from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { startOpsRunner, supabaseOpsStore, type AnyPlaybookRuntime, type OpsActionExecutor } from "../modules/ops/index.js";
import { startFollowUpLadderScheduler } from "../modules/followups/index.js";
import { orgTimezone } from "../modules/org/index.js";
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
    "messaging.message_driver": driver["messaging.message_driver"], // ORC-P2 (lane M's action), our driver app
    "messaging.text_driver": driver["messaging.text_driver"], // ORC-P2 (lane M's action), the driver line
  };
}

/** The scheduler entry (schedulers.ts, lane `general`). Limits count the CARRIER's day, never the UTC day. */
export function startOrchestrator(env: Env): void {
  startOpsRunner(env, {
    playbooks: opsPlaybooks(env),
    executors: opsExecutors(env),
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
