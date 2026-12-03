/**
 * How a follow-up reads as a CASE (OPERATIONS-ORCHESTRATOR-PLAN D-ORC7–D-ORC9, D-ORC17, D-ORC22; ORC-C3): its
 * colour with the reason, where it came from, how far its ladder climbed, and what became of each message
 * about it. Pure, so the words are tested once; the colour itself is the API's (`caseColour`), never
 * recomputed here — the desk, the briefings and Ask 360 read one answer (D-AIN4).
 */
import {
  CASE_COLOUR_LABELS,
  CASE_COLOUR_REASON_LABELS,
  FOLLOW_UP_COMMUNICATION_CHANNEL_LABELS,
  FOLLOW_UP_COMMUNICATION_STATUS_LABELS,
  FOLLOW_UP_SOURCE_KIND_LABELS,
  formatDisplayDateTime,
  policyActorName,
  type CaseColour,
  type FollowUpCommunication,
  type FollowUpLine,
} from "@silvicom/shared";
import type { BadgeTone } from "@/lib/badges";

/** D-ORC9's four words onto the badge tones: resolved is success, waiting caution, unresolved danger, no data neutral. */
export const CASE_COLOUR_TONE: Record<CaseColour, BadgeTone> = { green: "success", yellow: "caution", red: "danger", gray: "neutral" };

/** "Unresolved", danger — the colour's name; the reason is said beside it, never folded into the badge. */
export function caseBadge(line: Pick<FollowUpLine, "colour" | "colourReason">): { tone: BadgeTone; text: string; reason: string } {
  return { tone: CASE_COLOUR_TONE[line.colour], text: CASE_COLOUR_LABELS[line.colour], reason: CASE_COLOUR_REASON_LABELS[line.colourReason] };
}

/**
 * The case's facts in sentences, only those it has: a rule line from Samsara has no source row, no ladder
 * and no playbook close, and says nothing here rather than three "none"s.
 */
export function caseFacts(line: Pick<FollowUpLine, "source" | "escalationLevel" | "escalatedAt" | "closedByPolicy">): { key: string; text: string }[] {
  const out: { key: string; text: string }[] = [];
  if (line.source) out.push({ key: "source", text: `Opened from: ${FOLLOW_UP_SOURCE_KIND_LABELS[line.source.kind]}` });
  if (line.escalationLevel > 0) {
    const when = line.escalatedAt ? `, ${formatDisplayDateTime(line.escalatedAt)}` : "";
    out.push({ key: "ladder", text: `Escalated: rung ${line.escalationLevel}${when}` });
  }
  if (line.closedByPolicy) out.push({ key: "closed", text: `Closed by ${policyActorName(line.closedByPolicy)}` });
  return out;
}

/** A message's status tone: failed or opted out asks for a person; read and replied are what was wanted. */
export function messageTone(status: FollowUpCommunication["status"]): BadgeTone {
  if (status === "failed" || status === "opted_out") return "danger";
  if (status === "read" || status === "replied") return "success";
  if (status === "delivered") return "info";
  return "neutral";
}

/** "Text to +1 512 … · Mira Desk" / "Reply by text · Angel Perez". */
export function messageHeading(c: Pick<FollowUpCommunication, "channel" | "direction" | "author">): string {
  const channel = FOLLOW_UP_COMMUNICATION_CHANNEL_LABELS[c.channel];
  return c.direction === "inbound" ? `Reply · ${channel} · ${c.author}` : `${channel} · ${c.author}`;
}

/** "Read 12/03/2026 14:31", or "No receipt yet". */
export function messageStatusText(c: Pick<FollowUpCommunication, "status" | "statusAt">): string {
  const label = FOLLOW_UP_COMMUNICATION_STATUS_LABELS[c.status];
  return c.statusAt && c.status !== "unknown" ? `${label} ${formatDisplayDateTime(c.statusAt)}` : label;
}
