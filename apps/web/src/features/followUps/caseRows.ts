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
  FOLLOW_UP_RUN_STATE_LABELS,
  FOLLOW_UP_RUN_STEP_KIND_LABELS,
  FOLLOW_UP_RUN_STEP_OUTCOME_LABELS,
  FOLLOW_UP_SOURCE_KIND_LABELS,
  formatDisplayDateTime,
  groupRunSteps,
  policyActorName,
  runHoldText,
  splitTurns,
  workerTurns,
  type FollowUpCommunication,
  type FollowUpLine,
  type OpsRunTimeline,
} from "@silvicom/shared";
import { CASE_COLOUR_TONE, type BadgeTone } from "@/lib/badges";

// D-ORC9's colours onto badge tones live in `@/lib/badges` since ORC-R2: the Operations page paints the same four.
export { CASE_COLOUR_TONE };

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

/** The run's playbook's words for its own holds, by key (`FollowUpDetail.holdLabels`, ORC-C4). */
type HoldLabels = Readonly<Record<string, string>>;

/**
 * "Held — Ran out of attempts" / "Waiting": where the run stands, with why it ended when it did. A playbook's
 * own hold reads as its declaration words it (`holdLabels`, served by the API from K4b's `playbookHoldLabel`).
 */
export function runStateText(run: Pick<OpsRunTimeline["run"], "state" | "reason">, holdLabels: HoldLabels = {}): string {
  const state = FOLLOW_UP_RUN_STATE_LABELS[run.state];
  return run.reason ? `${state} — ${runHoldText(run.reason, holdLabels)}` : state;
}

/**
 * The action a run in `awaiting_confirm` waits on: the newest `awaiting_confirm` step's action and its
 * capability (runner.ts writes both on that step, ORC-K3), and who it acted as — its preparer, who may not decide
 * it (Q-ORC23). Null when the run waits on nobody, or the step
 * names no action — nothing to confirm then, so no buttons (ORC-C4).
 */
export function pendingConfirm(timeline: Pick<OpsRunTimeline, "run" | "steps">): { actionId: string; capability: string; principal: string | null } | null {
  if (timeline.run.state !== "awaiting_confirm") return null;
  for (let i = timeline.steps.length - 1; i >= 0; i--) {
    const s = timeline.steps[i]!;
    if (s.outcome !== "awaiting_confirm") continue;
    return s.actionId && s.detail.capability ? { actionId: s.actionId, capability: s.detail.capability, principal: s.principal } : null;
  }
  return null;
}

/** One row of the run's history: an engine step (or a folded run of identical ones), or one AI worker turn. */
export type RunRow =
  | { key: string; type: "step"; text: string; when: string }
  | { key: string; type: "turn"; ended: "decided" | "fell_back" | "open"; lines: string[]; when: string };

/** A worker turn's heading, by how it ended. */
export const TURN_HEADINGS: Record<Extract<RunRow, { type: "turn" }>["ended"], string> = {
  decided: "The AI worker looked at it",
  fell_back: "The AI worker could not finish",
  open: "The AI worker is looking at it",
};

/**
 * The run's history, oldest first. The engine's steps keep their rows, with a minute-by-minute re-check folded into
 * one (`groupRunSteps`): "Checked · held: counting" × 240 over four hours reads as one row with its count and span.
 * An AI worker's `turn · tool · decide · fallback` steps (ORC-C5) become one row per turn in words (`workerTurns`):
 * what it looked at, what it did or was not allowed to do, and what it decided — never "Used tool · done" × 6.
 */
export function runRows(timeline: Pick<OpsRunTimeline, "steps">, holdLabels: HoldLabels = {}): RunRow[] {
  const out: RunRow[] = [];
  for (const { from, to, turn } of splitTurns(timeline.steps)) {
    const seg = timeline.steps.slice(from, to);
    if (turn) {
      for (const t of workerTurns(seg, holdLabels)) out.push({ key: `turn:${out.length}:${t.at}`, type: "turn", ended: t.ended, lines: t.lines, when: formatDisplayDateTime(t.at) });
    } else {
      for (const g of groupRunSteps(seg)) {
        const what = `${FOLLOW_UP_RUN_STEP_KIND_LABELS[g.kind]} · ${FOLLOW_UP_RUN_STEP_OUTCOME_LABELS[g.outcome]}`;
        const why = g.holdReason ? `: ${runHoldText(g.holdReason, holdLabels)}` : "";
        const times = g.count > 1 ? ` (×${g.count})` : "";
        const when = g.count > 1 ? `${formatDisplayDateTime(g.firstAt)} – ${formatDisplayDateTime(g.lastAt)}` : formatDisplayDateTime(g.firstAt);
        out.push({ key: `${out.length}:${g.firstAt}`, type: "step", text: `${what}${why}${times}`, when });
      }
    }
  }
  return out;
}
