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
// spent; `refused` → failed. A `held` (the line's 9-to-8, in the carrier's zone as `driverLineTexter(orgTimezone)`
// reads it) defers the action to the window's next opening (`nextSmsWindow`, ORC-P2b), which the runner keeps
// pending until then and expires past the playbook's `maxDeferMin`; the zone is read only for a held send.
//
// ── WHO SENT IT ──────────────────────────────────────────────────────────────────────────────────
// Lane M's actions write the playbook's principal on the ledger row (`author_ref`); the runner hands it to every
// executor since ORC-K6a (D-ORC39).
import { nextSmsWindow, type DriverSendOutcome } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { getSupabaseAdmin } from "../../lib/supabaseAdmin.js";
import { driverLineTexter, messageDriver, textDriver } from "../../modules/messaging/index.js";
import { opsExecutionOfDriverSend, type OpsActionExecutor, type OpsExecution } from "../../modules/ops/index.js";
import { orgTimezone } from "../../modules/org/index.js";

type ExecuteArgs = Parameters<OpsActionExecutor["execute"]>[0];

/** A send's outcome as the outbox's; `windowEnd` is asked only for a `held` send (the header). */
export async function driverSendExecution(out: DriverSendOutcome, windowEnd: () => Promise<string>): Promise<OpsExecution> {
  return opsExecutionOfDriverSend(out, out.outcome === "held" ? await windowEnd() : null);
}

/** The action's own input, with the outbox action's id: the ledger row names the action that sent it. */
const inputOf = (a: ExecuteArgs) => ({ ...a.request, actionId: a.actionId }) as Parameters<typeof messageDriver>[2];
const ctxOf = (a: ExecuteArgs) => ({ orgId: a.orgId, policyRef: a.principal ?? null });

/** The two driver channels, keyed by capability — the lines `opsExecutors` (opsRegistry.ts) registers. */
export function driverMessageExecutors(env: Env): Record<"messaging.message_driver" | "messaging.text_driver", OpsActionExecutor> {
  const admin = getSupabaseAdmin(env);
  const texter = driverLineTexter(orgTimezone);
  const windowEnd = (a: ExecuteArgs) => async () => nextSmsWindow(new Date(), [await orgTimezone(admin, a.orgId)]).toISOString();
  return {
    "messaging.message_driver": { execute: async (a: ExecuteArgs) => driverSendExecution(await messageDriver(admin, ctxOf(a), inputOf(a)), windowEnd(a)) },
    "messaging.text_driver": { execute: async (a: ExecuteArgs) => driverSendExecution(await textDriver(admin, env, texter, ctxOf(a), inputOf(a)), windowEnd(a)) },
  };
}
