import { z } from "zod";
import { recordId } from "./recordId.js";
import {
  COMMUNICATION_CHANNELS,
  COMMUNICATION_DIRECTIONS,
  COMMUNICATION_EVENT_KINDS,
  type CommunicationChannel,
  type CommunicationStatus,
} from "./communicationsContract.js";

/**
 * The case half of a follow-up's drawer (OPERATIONS-ORCHESTRATOR-PLAN ORC-C3): the messages about it. Kept
 * out of followUpContract.ts, which sits at its line budget; that file's `followUpDetailSchema` carries
 * these fields.
 *
 * ── THE MESSAGES (D-ORC17) ─────────────────────────────────────────────────────────────────────────
 * One row per message in the communication ledger that names the case, or reached the case's driver or unit
 * since the problem was first seen (`readCaseCommunications`, modules/messaging/communicationsReads.ts). The
 * status is derived from the message's events by `communicationStatus` — never stored — so the desk shows
 * "read 14:31" from the same answer a briefing counts.
 */

export const FOLLOW_UP_COMMUNICATION_STATUSES = [...COMMUNICATION_EVENT_KINDS, "unknown"] as const satisfies readonly CommunicationStatus[];

export const followUpCommunicationSchema = z.object({
  id: recordId(),
  channel: z.enum(COMMUNICATION_CHANNELS),
  direction: z.enum(COMMUNICATION_DIRECTIONS),
  /** The phone or e-mail it went to or came from, as used for THIS message. */
  address: z.string().nullable(),
  /** True when the message names this case; false when it reached the case's driver or unit untagged. */
  tagged: z.boolean(),
  subject: z.string().nullable(),
  excerpt: z.string(),
  /** Who wrote it: a person's name, "Automatic check · idling", "Silvicom 360", or the driver for a reply. */
  author: z.string(),
  at: z.string(),
  status: z.enum(FOLLOW_UP_COMMUNICATION_STATUSES),
  statusAt: z.string().nullable(),
});
export type FollowUpCommunication = z.infer<typeof followUpCommunicationSchema>;

/** The channel, in the desk's words. */
export const FOLLOW_UP_COMMUNICATION_CHANNEL_LABELS: Record<CommunicationChannel, string> = {
  driver_app: "Driver app",
  sms: "Text",
  push: "Push",
  email: "Email",
  call: "Call",
};

/** What became of it, in the desk's words. `unknown`: no receipt recorded yet. */
export const FOLLOW_UP_COMMUNICATION_STATUS_LABELS: Record<CommunicationStatus, string> = {
  queued: "Queued",
  sent: "Sent",
  delivered: "Delivered",
  read: "Read",
  failed: "Failed",
  replied: "Replied",
  opted_out: "Opted out",
  unknown: "No receipt yet",
};
