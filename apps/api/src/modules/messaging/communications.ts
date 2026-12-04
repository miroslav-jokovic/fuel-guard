import type { SupabaseClient } from "@supabase/supabase-js";
import {
  communicationEventInputSchema,
  communicationInputSchema,
  type CommunicationEventInput,
  type CommunicationInput,
} from "@silvicom/shared";

/**
 * The communication ledger's one writer (OPERATIONS-ORCHESTRATOR-PLAN D-ORC17, ORC-M1; tables
 * `communications` + `communication_events`, contract `packages/shared/src/communicationsContract.ts`).
 *
 * Every sender — driver line SMS, applicant SMS, push, alert routing, mail (ORC-M3) and the orchestrator's
 * Samsara messages (ORC-M2) — calls `recordCommunication()` once per message beside its own transport
 * write, so "every message to driver 4411, any channel" is one query (ORC-M3's proof; its reader ships after migrate-staging has applied the tables, §8.1).
 *
 * ── Two failure policies, chosen by the caller ───────────────────────────────────────────────────
 * A transport that has ALREADY sent must not fail because the ledger write did: the driver got the text,
 * and throwing now would tell the operator nothing happened when something did (the same rule as
 * `LedgerAdapter.settle`, D-ORC14). That is the default — `recordCommunication` logs loudly and returns
 * null. The orchestrator's own sends pass `{ strict: true }`: there the row is written BEFORE the call
 * (D-ORC15 needs the text and the send time to reconcile a Samsara message that returns no id), and a
 * ledger that cannot be written is a reason not to send.
 *
 * Both writes go through SQL functions (`record_communication`, `record_communication_event`) because the
 * message and its first fact must land in one transaction, and because an event's once-only rule cannot be
 * a unique index on a partitioned table (0694's header). Every call carries the org; the functions refuse
 * a fact on another carrier's message (CM020) and a driver outside the carrier (composite FK).
 */

export interface RecordOptions {
  /** Throw instead of logging and returning null (the orchestrator's pre-send write). */
  strict?: boolean;
}

function fail(what: string, message: string, strict: boolean | undefined): null {
  if (strict) throw new Error(`[communications] ${what}: ${message}`);
  console.error(`[communications] ${what} failed: ${message}`);
  return null;
}

/** Records one message and its first fact. Idempotent on `(orgId, dedupKey)`: a repeat returns the first id. */
export async function recordCommunication(
  admin: SupabaseClient,
  input: CommunicationInput,
  opts: RecordOptions = {},
): Promise<string | null> {
  const parsed = communicationInputSchema.safeParse(input);
  if (!parsed.success) return fail(`record ${input.dedupKey}`, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), opts.strict);
  const c = parsed.data;
  const { data, error } = await admin.rpc("record_communication", {
    p_org: c.orgId,
    p_channel: c.channel,
    p_direction: c.direction,
    p_counterpart_kind: c.counterpartKind,
    p_counterpart_id: c.counterpartId,
    p_counterpart_address: c.counterpartAddress,
    p_driver_id: c.driverId,
    p_vehicle_id: c.vehicleId,
    p_case_id: c.caseId,
    p_run_id: c.runId,
    p_action_id: c.actionId,
    p_template_key: c.templateKey,
    p_template_version: c.templateVersion,
    p_subject: c.subject,
    p_body: c.body,
    p_provider: c.provider,
    p_provider_message_id: c.providerMessageId,
    p_dedup_key: c.dedupKey,
    p_author_kind: c.authorKind,
    p_author_ref: c.authorRef,
    p_first_event: c.firstEvent,
    p_occurred_at: c.occurredAt ?? null,
    p_in_reply_to: c.inReplyTo,
  });
  if (error) return fail(`record ${c.dedupKey}`, error.message, opts.strict);
  return (data as string | null) ?? null;
}

/**
 * Records one later fact about a message — a receipt, a read, a reply, an opt-out. Returns the event id,
 * or null when this `(message, eventKey)` was already recorded (a poller's repeat) or the write failed in
 * the non-strict mode.
 */
export async function recordCommunicationEvent(
  admin: SupabaseClient,
  input: CommunicationEventInput,
  opts: RecordOptions = {},
): Promise<string | null> {
  const parsed = communicationEventInputSchema.safeParse(input);
  if (!parsed.success) return fail(`event ${input.eventKey}`, parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "), opts.strict);
  const e = parsed.data;
  const { data, error } = await admin.rpc("record_communication_event", {
    p_org: e.orgId,
    p_communication: e.communicationId,
    p_kind: e.kind,
    p_occurred_at: e.occurredAt ?? null,
    p_event_key: e.eventKey,
    p_provider_status: e.providerStatus,
    p_detail: e.detail,
  });
  if (error) return fail(`event ${e.eventKey}`, error.message, opts.strict);
  return (data as string | null) ?? null;
}

/**
 * Telnyx's id, learned after a text's row was written BEFORE the send (B3, 0715): set once, from empty, and nothing
 * else — the guard refuses any other edit. Non-strict: the text has already gone; a failure here is logged and only
 * costs that text its delivery receipt.
 */
export async function setProviderMessageId(admin: SupabaseClient, orgId: string, communicationId: string, providerMessageId: string): Promise<void> {
  const { error } = await admin.from("communications").update({ provider_message_id: providerMessageId })
    .eq("org_id", orgId).eq("id", communicationId).is("provider_message_id", null);
  if (error) console.error(`[communications] provider id not kept on ${communicationId}: ${error.message}`);
}
