import { z } from "zod";
import { recordId } from "./recordId.js";

/**
 * The communication ledger — one row per message to or from a person outside the office user's screen,
 * on any channel, and the append-only events that say what became of it (OPERATIONS-ORCHESTRATOR-PLAN
 * D-ORC17, ORC-M1; tables `communications` + `communication_events`).
 *
 * ── Why one ledger and not a column on each sender ───────────────────────────────────────────────
 * Before this, "what did we tell driver 4411 this week?" was five queries against five transports —
 * `sms_outbox`, `idle_texts`, `notification_events` (pruned), alert deliveries, Brevo's own log — each with
 * its own words for "sent". The transports keep their role (retries, consent, quiet hours); each send ALSO
 * writes one row here through `recordCommunication()`, so the history is one query (ORC-M3's proof) and the
 * boss's §7 list (truck, driver, phone, issue, time, message, delivery/read, follow-up, resolution) is a
 * join, not copied columns.
 *
 * ── Evidence, so append-only ─────────────────────────────────────────────────────────────────────
 * Both tables are in `RETENTION_FORBIDDEN` and refuse UPDATE/DELETE for every role. A message's rendered
 * text is what the person was actually sent; a later template edit must never rewrite it. Status is never
 * stored on the message — it is DERIVED from its events (`communicationStatus` below), the same rule as the
 * case colour (D-ORC9): a stored status is a second source of truth that drifts from the events under it.
 */

/** Where the message travelled. Driver order is app → SMS → call (D-ORC18, Q-ORC4). */
export const COMMUNICATION_CHANNELS = [
  // A message in the driver's thread in OUR driver app — the driver channel first (D-ORC18 amended
  // 2026-12-02; 0699 replaced 0694's `samsara_app`: nothing is ever sent through Samsara).
  "driver_app",
  "sms", // Telnyx, any of the three lines (lib/sms.ts SMS_LINES)
  "push", // Expo push to our driver app
  "email", // Brevo (lib/mailer.ts)
  "call", // a phone call: a person's, logged, or since ORC-V1 the automated driver call (`messaging.call_driver`, D-ORC75)
] as const;
export type CommunicationChannel = (typeof COMMUNICATION_CHANNELS)[number];

export const COMMUNICATION_DIRECTIONS = ["outbound", "inbound"] as const;
export type CommunicationDirection = (typeof COMMUNICATION_DIRECTIONS)[number];

/**
 * Who is on the other end. `driver` covers applicants too — an applicant is a `drivers` row with status
 * `applicant`, and the applicant purge removes their rows with them. `user` is a login (an office push);
 * `alert_contact` is a routed alert recipient (0598); `lead` has no driver row yet (D-LS5); `address` is
 * a bare phone or e-mail nobody in our tables owns.
 */
export const COMMUNICATION_COUNTERPART_KINDS = ["driver", "user", "alert_contact", "lead", "address"] as const;
export type CommunicationCounterpartKind = (typeof COMMUNICATION_COUNTERPART_KINDS)[number];

/**
 * D-ORC17's list, plus a call's five outcomes (D-ORC75, 0719: `answered · voicemail · no_answer · busy · completed`,
 * `CALL_EVENT_KINDS` in driverCallContract.ts). Facts, in the order they usually happen; never a state machine.
 */
export const COMMUNICATION_EVENT_KINDS = ["queued", "sent", "delivered", "read", "failed", "replied", "opted_out", "answered", "voicemail", "no_answer", "busy", "completed"] as const;
export type CommunicationEventKind = (typeof COMMUNICATION_EVENT_KINDS)[number];

/** Who wrote a message: a policy principal (`policy:idling`), a person, or the system's own job. */
export const COMMUNICATION_AUTHOR_KINDS = ["user", "policy", "system", "counterpart"] as const;
export type CommunicationAuthorKind = (typeof COMMUNICATION_AUTHOR_KINDS)[number];

/** The longest body kept: an e-mail is the long one (a driver-app message is 4,000, `messages_body_check`). */
export const COMMUNICATION_TEXT_MAX = 20_000;

/** `<transport>:<id>` — the sender's own row, so a retried send records once (`sms_outbox:<uuid>`). */
const DEDUP_KEY_RE = /^[a-z][a-z0-9_]*:[A-Za-z0-9:._-]{1,200}$/;

const trimmed = (max: number) => z.string().trim().min(1).max(max);

/**
 * One message, as a sender records it. `occurredAt` defaults to now on the server; the first event
 * (usually `sent` or `queued`) is written with the message in one transaction, so a message never exists
 * without the fact that created it.
 */
export const communicationInputSchema = z
  .object({
    orgId: recordId(),
    channel: z.enum(COMMUNICATION_CHANNELS),
    direction: z.enum(COMMUNICATION_DIRECTIONS),
    counterpartKind: z.enum(COMMUNICATION_COUNTERPART_KINDS),
    /** The row a `user`, `alert_contact` or `lead` counterpart names; null for `driver` (use driverId) and `address`. */
    counterpartId: recordId().nullable().default(null),
    /** Phone (E.164) or e-mail as it was used for THIS message — the number can change later. */
    counterpartAddress: trimmed(320).nullable().default(null),
    /** The driver or applicant. Required for a `driver` counterpart; may also be set beside a `user` (their login). */
    driverId: recordId().nullable().default(null),
    /** Tractor or trailer the message was about (polymorphic, no FK — like `follow_ups` subjects). */
    vehicleId: recordId().nullable().default(null),
    /** The case (`follow_ups.id`), run (`ops_playbook_runs.id`) and action (`ops_actions.id`) behind it. */
    caseId: recordId().nullable().default(null),
    runId: recordId().nullable().default(null),
    actionId: recordId().nullable().default(null),
    templateKey: trimmed(120).nullable().default(null),
    templateVersion: z.number().int().min(1).nullable().default(null),
    subject: trimmed(300).nullable().default(null),
    body: z.string().max(COMMUNICATION_TEXT_MAX),
    /** `silvicom` (our driver app), `telnyx`, `brevo`, `expo` — free text so a new transport needs no migration. */
    provider: trimmed(40).nullable().default(null),
    /** The provider's id: Telnyx's message id, or our own `messages.id` for a driver-app message (D-ORC15). */
    providerMessageId: trimmed(200).nullable().default(null),
    /** Our idempotency key: the same key records once (see DEDUP_KEY_RE). */
    dedupKey: z.string().regex(DEDUP_KEY_RE, "dedupKey must be <transport>:<id>"),
    authorKind: z.enum(COMMUNICATION_AUTHOR_KINDS),
    /** `policy:idling`, a user id, `scheduler:alerts` — names who wrote it, for the audit trail. */
    authorRef: trimmed(120).nullable().default(null),
    /** The first fact. An inbound message is born `replied` when it answers one of ours, else `delivered`. */
    firstEvent: z.enum(COMMUNICATION_EVENT_KINDS),
    occurredAt: z.iso.datetime({ offset: true }).optional(),
    /** The inbound message this one answers, or the outbound one a reply answers. */
    inReplyTo: recordId().nullable().default(null),
  })
  .superRefine((v, ctx) => {
    // The table's `communications_counterpart` CHECK, stated for the reader: a driver counterpart IS
    // `driverId` (one column, so the roster merge moves one column); `address` names a bare phone or
    // e-mail; every other kind names its row in `counterpartId`.
    if (v.counterpartKind === "driver") {
      if (!v.driverId) ctx.addIssue({ code: "custom", path: ["driverId"], message: "a driver counterpart needs driverId" });
      if (v.counterpartId) ctx.addIssue({ code: "custom", path: ["counterpartId"], message: "a driver counterpart is named by driverId alone" });
    } else if (v.counterpartKind === "address") {
      if (v.counterpartId) ctx.addIssue({ code: "custom", path: ["counterpartId"], message: "an address counterpart names no row" });
      if (!v.counterpartAddress) ctx.addIssue({ code: "custom", path: ["counterpartAddress"], message: "an address counterpart needs the address" });
    } else if (!v.counterpartId) {
      ctx.addIssue({ code: "custom", path: ["counterpartId"], message: `a ${v.counterpartKind} counterpart needs its id` });
    }
    if (v.direction === "outbound" && v.firstEvent === "replied") {
      ctx.addIssue({ code: "custom", path: ["firstEvent"], message: "an outbound message cannot be born replied" });
    }
    if (v.templateVersion !== null && v.templateKey === null) {
      ctx.addIssue({ code: "custom", path: ["templateVersion"], message: "a template version needs its key" });
    }
  });
export type CommunicationInput = z.input<typeof communicationInputSchema>;
export type CommunicationRecord = z.output<typeof communicationInputSchema>;

/**
 * One later fact about a message. `eventKey` makes a poller idempotent: the Samsara tier sees the same
 * `isRead: true` every two minutes and must record `read` once (`samsara:read`), and a Telnyx receipt
 * retried by Telnyx records once (`telnyx:<receipt id>`).
 */
export const communicationEventInputSchema = z.object({
  orgId: recordId(),
  communicationId: recordId(),
  kind: z.enum(COMMUNICATION_EVENT_KINDS),
  occurredAt: z.iso.datetime({ offset: true }).optional(),
  eventKey: trimmed(200),
  /** The provider's own words, kept raw (`delivery_failed`, `isRead=true`). */
  providerStatus: trimmed(200).nullable().default(null),
  detail: z.record(z.string(), z.unknown()).nullable().default(null),
});
export type CommunicationEventInput = z.input<typeof communicationEventInputSchema>;

// ─── Derived status ─────────────────────────────────────────────────────────────────────────────

/**
 * What the desk shows for a message, derived from its events — never stored (see the header).
 *
 * The ORDER of events is not trusted: a delivery receipt can arrive after the read receipt, and a poll can
 * record `read` before the send's own `sent` lands. So status is the furthest point the message is known to
 * have reached, with two terminal facts on top:
 *   - `opted_out` wins over everything — the person said stop, and that is what the office must see.
 *   - `failed` wins over the progress below `delivered` but never over `delivered`/`read`/`replied`: a
 *     message the person read was not a failure, whatever a late receipt claims.
 */
export type CommunicationStatus = CommunicationEventKind | "unknown";

const PROGRESS: readonly CommunicationEventKind[] = ["queued", "sent", "delivered", "read", "replied"];

/**
 * A call's outcome (0719), when it has one: a voicemail beats `answered` (AMD can report a pick-up before it hears
 * the greeting), and a call that rang out or was busy says so. `completed` only means the line closed, so it is
 * the answer last, after the outcome it closed.
 */
const CALL_OUTCOMES: readonly CommunicationEventKind[] = ["voicemail", "answered", "no_answer", "busy"];

export function communicationStatus(events: ReadonlyArray<{ kind: CommunicationEventKind }>): CommunicationStatus {
  const kinds = new Set(events.map((e) => e.kind));
  if (kinds.has("opted_out")) return "opted_out";
  const call = CALL_OUTCOMES.find((k) => kinds.has(k));
  if (call) return call;
  let furthest = -1;
  for (const k of kinds) furthest = Math.max(furthest, PROGRESS.indexOf(k));
  if (kinds.has("failed") && furthest < PROGRESS.indexOf("delivered")) return "failed";
  if (furthest < 0 && kinds.has("completed")) return "completed";
  return furthest >= 0 ? PROGRESS[furthest]! : "unknown";
}
