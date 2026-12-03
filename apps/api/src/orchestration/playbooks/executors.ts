// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). The runner's executors for lane M's two
// driver channels (OPERATIONS-ORCHESTRATOR-PLAN D-ORC13, D-ORC18; step ORC-P2): `messaging.message_driver` (our
// driver app) and `messaging.text_driver` (the driver line). Each is a thin seam between the runner's shape
// (`OpsActionExecutor`: an outbox action in, `succeeded | failed | unknown` out) and lane M's own action, which
// keeps every rule of the send — the live-app check, consent, STOP, 9-to-8, the ledger key, replay. Nothing here
// decides whether to send: the runner decided, under the mode it read before this action (D-ORC11).
//
// ── HOW A SEND'S OUTCOME BECOMES THE OUTBOX'S ───────────────────────────────────────────────────────
// Lane K's one mapping, `opsExecutionOfDriverSend` (ORC-K6), not a second one here: `sent`/`replayed` succeed,
// `uncertain` is unknown and never re-sent (D-ORC15), `opted_out` is a recorded hold that spends no attempt
// (D-ORC37), `refused` fails with lane M's code. `held` (the line's 9-to-8) is passed NO window end, so it fails
// as before: the playbook's gate holds quiet hours before planning a message, so this is only a send that crossed
// 8 pm between the gate and the line, and the seam does not know the carrier's zone to name the morning.
//
// ── WHO SENT IT ──────────────────────────────────────────────────────────────────────────────────
// The runner hands every call its principal, `policy:<key>@<version>` (D-ORC39, ORC-K6), and lane M's actions
// write it on the ledger row (`author_ref`), so the communication names the playbook that sent it.
import type { DriverSendOutcome } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { driverLineTexter, messageDriver, textDriver } from "../../modules/messaging/index.js";
import { opsExecutionOfDriverSend, type OpsActionExecutor, type OpsExecuteCall, type OpsExecution } from "../../modules/ops/index.js";
import { orgTimezone } from "../../modules/org/index.js";

type ExecuteArgs = OpsExecuteCall;

/** Lane M's outcome as the outbox's, through lane K's mapping (see the header). */
export const asExecution = (out: DriverSendOutcome): OpsExecution => opsExecutionOfDriverSend(out, null);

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
