// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). The runner's executors for lane M's two
// driver channels (OPERATIONS-ORCHESTRATOR-PLAN D-ORC13, D-ORC18; step ORC-P2): `messaging.message_driver` (our
// driver app) and `messaging.text_driver` (the driver line). Each is a thin seam between the runner's shape
// (`OpsActionExecutor`: an outbox action in, `succeeded | failed | unknown` out) and lane M's own action, which
// keeps every rule of the send — the live-app check, consent, STOP, 9-to-8, the ledger key, replay. Nothing here
// decides whether to send: the runner decided, under the mode it read before this action (D-ORC11).
//
// ── HOW A SEND'S OUTCOME BECOMES THE OUTBOX'S ───────────────────────────────────────────────────────
// Lane K's one mapping, `opsExecutionOfDriverSend` (ORC-K6a, D-ORC38): `sent`/`replayed` → succeeded; `uncertain` →
// unknown, never re-sent (D-ORC15); `opted_out` (ORC-M4, D-ORC37) → a recorded hold, not a failure and no attempt
// spent; `refused` → failed. A `held` (the line's 9-to-8) is passed no window end here, so it stays a failure as
// it was in P2; ORC-P2b passes the window's end so it defers instead.
//
// ── WHO SENT IT ──────────────────────────────────────────────────────────────────────────────────
// Lane M's actions write the playbook's principal on the ledger row (`author_ref`); the runner hands it to every
// executor since ORC-K6a (D-ORC39).
import type { DriverSendOutcome } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { driverLineTexter, messageDriver, textDriver } from "../../modules/messaging/index.js";
import { opsExecutionOfDriverSend, type OpsActionExecutor, type OpsExecution } from "../../modules/ops/index.js";
import { orgTimezone } from "../../modules/org/index.js";

type ExecuteArgs = Parameters<OpsActionExecutor["execute"]>[0];

export function asExecution(out: DriverSendOutcome): OpsExecution {
  return opsExecutionOfDriverSend(out, null);
}

/** The action's own input, with the outbox action's id: the ledger row names the action that sent it. */
const inputOf = (a: ExecuteArgs) => ({ ...a.request, actionId: a.actionId }) as Parameters<typeof messageDriver>[2];
const ctxOf = (a: ExecuteArgs) => ({ orgId: a.orgId, policyRef: a.principal ?? null });

/** The two driver channels, keyed by capability — the lines `opsExecutors` (opsRegistry.ts) registers. */
export function driverMessageExecutors(env: Env): Record<"messaging.message_driver" | "messaging.text_driver", OpsActionExecutor> {
  const admin = getSupabaseAdmin(env);
  const texter = driverLineTexter(orgTimezone);
  return {
    "messaging.message_driver": { execute: async (a: ExecuteArgs) => asExecution(await messageDriver(admin, ctxOf(a), inputOf(a))) },
    "messaging.text_driver": { execute: async (a: ExecuteArgs) => asExecution(await textDriver(admin, env, texter, ctxOf(a), inputOf(a))) },
  };
}
