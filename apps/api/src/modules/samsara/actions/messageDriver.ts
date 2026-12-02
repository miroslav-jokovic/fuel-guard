import type { SupabaseClient } from "@supabase/supabase-js";
import { samsaraMessageDriverAction, type SamsaraMessageDriverInput } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { recordCommunication, recordCommunicationEvent } from "../../messaging/index.js";
import { samsaraFetch } from "../lib/samsaraHttp.js";
import { loadSamsaraToken } from "../lib/samsaraToken.js";

/**
 * `samsara.message_driver` — one message to one driver in the Samsara driver app (OPERATIONS-ORCHESTRATOR-
 * PLAN D-ORC13, D-ORC15, D-ORC18; declaration in `packages/shared/src/samsaraMessagesContract.ts`).
 *
 * ── The order is the safety ──────────────────────────────────────────────────────────────────────
 * 1. Resolve the driver's Samsara id inside the org. None → refused, nothing written.
 * 2. Record the message (`communications`, strict) under the action's idempotency key, BEFORE the call:
 *    the reconcile needs the driver, the text and the send time, because the POST returns no id (D-ORC15).
 * 3. CLAIM the send by recording its `sent` fact under the fixed key `samsara:post`. That write is
 *    once-only per message (0694, advisory lock), so of two callers racing one key exactly one gets an id
 *    and sends; a replay after a crash finds the claim and returns `replayed` WITHOUT sending — whether the
 *    first POST landed is the reconcile's question, never a reason to send again.
 * 4. POST once, no retry: a 5xx or a timeout may have delivered, so it stays `sent` and the reconcile
 *    decides (matched, or `unverified` after ten minutes). A 4xx was refused before anything was sent
 *    (401 = the token lacks Write Messages, Q-ORC3; 429 = rate limited) and is recorded `failed`.
 *
 * Replies are not read here; they arrive through the messages poll as data (D-ORC19).
 */

export interface MessageDriverContext {
  orgId: string;
  /** `run:<run_id>:<step_key>:<attempt>` (opsIdempotencyKey) — the action's key, persisted first. */
  idempotencyKey: string;
  /** `policy:idling` or a user id: who is sending. */
  authorKind: "policy" | "user";
  authorRef: string;
  runId?: string | null;
  actionId?: string | null;
  caseId?: string | null;
  vehicleId?: string | null;
  templateKey?: string | null;
  templateVersion?: number | null;
}

export type MessageDriverOutcome =
  | { outcome: "sent"; communicationId: string }
  | { outcome: "replayed"; communicationId: string }
  /** Refused before anything left: unknown driver, no token, or a 4xx. Safe to try again with a NEW attempt. */
  | { outcome: "refused"; communicationId: string | null; reason: string }
  /** A 5xx or network failure after the claim: may have landed. The reconcile decides; never re-send. */
  | { outcome: "uncertain"; communicationId: string; reason: string };

export interface MessageDriverDeps {
  fetchImpl?: typeof fetch;
  token?: string;
}

export async function messageDriver(
  admin: SupabaseClient,
  env: Env,
  ctx: MessageDriverContext,
  input: SamsaraMessageDriverInput,
  deps: MessageDriverDeps = {},
): Promise<MessageDriverOutcome> {
  // The owner's switch (envSamsara.ts): live sending stays off until Write Messages is granted and re-probed.
  if (!env.SAMSARA_MESSAGE_SEND_ENABLED) return { outcome: "refused", communicationId: null, reason: "sending is off (SAMSARA_MESSAGE_SEND_ENABLED)" };
  const parsed = samsaraMessageDriverAction.input.safeParse(input);
  if (!parsed.success) return { outcome: "refused", communicationId: null, reason: "invalid input" };
  const { driverId, text } = parsed.data;

  const { data: driver, error: driverError } = await admin
    .from("drivers")
    .select("samsara_driver_id")
    .eq("org_id", ctx.orgId)
    .eq("id", driverId)
    .maybeSingle();
  if (driverError) throw new Error(`messageDriver: driver read failed: ${driverError.message}`);
  const samsaraId = (driver as { samsara_driver_id: string | null } | null)?.samsara_driver_id ?? null;
  if (!samsaraId) return { outcome: "refused", communicationId: null, reason: "driver has no Samsara id in this org" };

  const token = deps.token ?? (await loadSamsaraToken(admin, env, ctx.orgId));
  if (!token) return { outcome: "refused", communicationId: null, reason: "no Samsara token" };

  const communicationId = await recordCommunication(admin, {
    orgId: ctx.orgId,
    channel: "samsara_app",
    direction: "outbound",
    counterpartKind: "driver",
    driverId,
    vehicleId: ctx.vehicleId ?? null,
    caseId: ctx.caseId ?? null,
    runId: ctx.runId ?? null,
    actionId: ctx.actionId ?? null,
    templateKey: ctx.templateKey ?? null,
    templateVersion: ctx.templateVersion ?? null,
    body: text,
    provider: "samsara",
    dedupKey: ctx.idempotencyKey,
    authorKind: ctx.authorKind,
    authorRef: ctx.authorRef,
    firstEvent: "queued",
  }, { strict: true });
  if (!communicationId) throw new Error("messageDriver: the ledger returned no id");

  const claim = await recordCommunicationEvent(admin, {
    orgId: ctx.orgId, communicationId, kind: "sent", eventKey: "samsara:post",
  }, { strict: true });
  if (!claim) return { outcome: "replayed", communicationId };

  let res: Response;
  try {
    res = await samsaraFetch(env, token, new URL("/v1/fleet/messages", env.SAMSARA_API_URL), {
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ driverIds: [/^\d+$/.test(samsaraId) ? Number(samsaraId) : samsaraId], text }),
      },
      retry: false,
      timeoutMs: samsaraMessageDriverAction.timeoutMs,
      fetchImpl: deps.fetchImpl,
    });
  } catch (e) {
    return { outcome: "uncertain", communicationId, reason: e instanceof Error ? e.message : String(e) };
  }
  if (res.ok) return { outcome: "sent", communicationId };
  if (res.status >= 500) return { outcome: "uncertain", communicationId, reason: `http_${res.status}` };

  const detail = (await res.text().catch(() => "")).slice(0, 200);
  await recordCommunicationEvent(admin, {
    orgId: ctx.orgId, communicationId, kind: "failed", eventKey: "samsara:post_refused",
    providerStatus: `http_${res.status}`, detail: detail ? { body: detail } : null,
  });
  return { outcome: "refused", communicationId, reason: `http_${res.status}` };
}
