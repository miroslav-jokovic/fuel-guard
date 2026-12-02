// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). What the orchestrator's runner runs
// (OPERATIONS-ORCHESTRATOR-PLAN ORC-K3): the playbooks (lane P) and, per capability, the collector's executor
// (lane M). ONE line each when a lane ships one; the runner loads exactly these.
//
// Empty at ORC-K3 on purpose: the engine ships before its first playbook (ORC-P1 waits on K3 + C2) and its
// first executor (ORC-M2, `samsara.message_driver`, waits on Q-ORC3). An empty runner claims nothing — no run
// exists until a playbook's detector starts one — so shipping it now costs one indexed query per 30 s.
import { dayRangeInstants, todayInZone } from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { startOpsRunner, type AnyPlaybookRuntime, type OpsActionExecutor } from "../modules/ops/index.js";
import { orgTimezone } from "../modules/org/index.js";

export const OPS_PLAYBOOKS: readonly AnyPlaybookRuntime[] = [];

export const OPS_EXECUTORS: Readonly<Record<string, OpsActionExecutor>> = {};

/** The scheduler entry (schedulers.ts, lane `general`). Limits count the CARRIER's day, never the UTC day. */
export function startOrchestrator(env: Env): void {
  startOpsRunner(env, {
    playbooks: OPS_PLAYBOOKS,
    executors: OPS_EXECUTORS,
    dayStart: async (orgId, now) => {
      const zone = await orgTimezone(getSupabaseAdmin(env), orgId);
      const today = todayInZone(now, zone);
      return dayRangeInstants(today, today, zone).start;
    },
  });
}
