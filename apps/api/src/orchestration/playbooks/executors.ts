// src/orchestration/ — the sanctioned home of cross-module chains (P1.8). The runner's executors for lane M's two
// driver channels (OPERATIONS-ORCHESTRATOR-PLAN D-ORC13, D-ORC18; step ORC-P2): `messaging.message_driver` (our
// driver app) and `messaging.text_driver` (the driver line). Each is a thin seam between the runner's shape
// (`OpsActionExecutor`: an outbox action in, `succeeded | failed | unknown` out) and lane M's own action, which
// keeps every rule of the send — the live-app check, consent, STOP, 9-to-8, the ledger key, replay. Nothing here
// decides whether to send: the runner decided, under the mode it read before this action (D-ORC11).
//
// ── HOW A SEND'S OUTCOME BECOMES THE OUTBOX'S ───────────────────────────────────────────────────────
// - `sent`, `replayed` → succeeded, with the ledger row's id (the desk and the settle tier find the message by it).
// - `uncertain` → unknown: the outbox marks the action `unverified`, and it is never re-sent (D-ORC15).
// - `refused` → failed, with lane M's reason code.
// - `held` (quiet hours, the line's 9-to-8) → failed `held: quiet_hours`. The runner's executor answer has no
//   "not now", so a held text spends its action rather than being retried. The playbook's gate holds quiet
//   hours BEFORE planning a message, so this is only a send that crossed 8 pm between the gate and the line.
//   Named for lane K (log entry ORC-P2): an `OpsExecution` kind for "held, ask again" would let it wait instead.
//
// ── WHO SENT IT ──────────────────────────────────────────────────────────────────────────────────
// Lane M's actions write the playbook's principal on the ledger row (`author_ref`). The runner knows it
// (`policy:<key>`) but does not hand it to `execute` today, so `principal` is read when it is there and the
// ledger row says "policy" without a name until it is. Named for lane K, not worked around.
import type { DriverSendOutcome } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { driverLineTexter, messageDriver, textDriver } from "../../modules/messaging/index.js";
import type { OpsActionExecutor, OpsExecution } from "../../modules/ops/index.js";
import { orgTimezone } from "../../modules/org/index.js";

type ExecuteArgs = Parameters<OpsActionExecutor["execute"]>[0] & { principal?: string };

export function asExecution(out: DriverSendOutcome): OpsExecution {
  switch (out.outcome) {
    case "sent":
    case "replayed":
      return { kind: "succeeded", result: { outcome: out.outcome, communicationId: out.communicationId } };
    case "uncertain":
      return { kind: "unknown", error: `uncertain (communication ${out.communicationId ?? "not recorded"})` };
    case "held":
      return { kind: "failed", error: `held: ${out.reason}` };
    case "refused":
      return { kind: "failed", error: `refused: ${out.reason}` };
  }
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
