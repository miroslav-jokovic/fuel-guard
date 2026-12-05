import { ACTION_REGISTRY } from "./capabilities/index.js";
import { policyActorName } from "./followUpContract.js";
import { runHoldText } from "./followUpCaseDetail.js";
import { runStepText, wouldStopText } from "./followUpRunStepText.js";
import { OPS_HARNESS_WORDS, type OPS_DECIDE_OUTCOMES, type OpsTurnFailure } from "./ops/worker.js";
import type { OpsTimelineStep } from "./ops/runTimeline.js";

/**
 * The AI worker's turns in the desk's words (OPERATIONS-ORCHESTRATOR-PLAN ORC-C5; D-ORC57: "the problem's desk row
 * shows the worker's timeline: what it saw, what it did, … why it closed, in words"). A turn is the run of
 * `turn · tool · decide · fallback` steps one wake wrote (0714, `modules/ops/turn/runTurn.ts`); this file reads
 * only what the timeline contract carries for them (`OpsTimelineStep.worker`, runTimeline.ts) and says it:
 *
 *   Looked at: vehicle now, driver on truck, weather at truck
 *   Did: notify driver                                                     (`on`: sent)
 *   Would have: notify driver — nothing sent (watch only)                 (Shadow: it would have gone)
 *   Would have: notify driver — but it would have been stopped: <why>     (Shadow: the executor would have said no)
 *   Wanted to: notify driver — not allowed: The driver is driving, …        (a harness refusal, D-ORC51)
 *   Decided: no action needed (Engine needed for a stated mechanical reason) — "<the worker's summary>"
 *   The AI service did not answer; the standard rule decided instead.        (fallback, D-ORC54)
 *
 * ── WHAT IS DERIVED, AND FROM WHERE ──────────────────────────────────────────────────────────────────────
 * - An action tool's line says what became of it: runTurn.ts hands the action to `actOne`, whose `act` step lands
 *   inside the turn; that step's outcome (and Shadow's `wouldStop`, D-ORC110) is folded into the one line. ORC-C5c,
 *   2026-12-05: production's first worker turns read "Did: notify driver" then "Acted · would have acted" — "Did"
 *   in Shadow, where nothing is sent, and "would have acted" where `on` could not have sent it (`no_executor`).
 * - A refusal's words are `OPS_HARNESS_WORDS` — "each check in words the model and the desk timeline read".
 * - An action's name is its capability's (`ACTION_REGISTRY`), found from the tool name the model used (dots become
 *   underscores on the wire, runTurn.ts `toolName`); a legit reason reads as the playbook's own hold label
 *   (`runHoldText` with the API's `holdLabels`), the same words the run's holds use.
 * - A read tool has no label of its own yet (`OpsReadToolDef` carries a model-facing `description` only), so it
 *   reads as its name with spaces — the rule `runHoldText` already applies to an unlabelled hold. A tool's own
 *   desk label is lane P's/K's to add to the tool definition; it is not restated here.
 *
 * Pure: tested once (followUpWorkerTurn.test.ts); the drawer and any later reader say the same sentences.
 */

type OpsDecideOutcome = (typeof OPS_DECIDE_OUTCOMES)[number];

/** How a turn ended, as the desk says it. */
export const FOLLOW_UP_DECIDE_LABELS: Record<OpsDecideOutcome, string> = {
  resolved: "fixed",
  waiting: "wait and check again",
  escalate: "hand it to a person",
  legit: "no action needed",
};

/** Why a turn fell back to the standard rule (`OPS_TURN_FAILURES`), as the desk says it. */
export const FOLLOW_UP_TURN_FAILURE_LABELS: Record<OpsTurnFailure, string> = {
  refusal: "The AI declined to answer",
  max_tokens: "The AI's answer ran too long",
  no_decide: "The AI did not reach a decision",
  decide_invalid: "The AI's decision broke the rules twice",
  budget: "Today's AI budget is spent",
  api_error: "The AI service did not answer",
  no_api_key: "The AI is not set up on this server",
  deadline: "The AI ran out of time",
};

const WORKER_KINDS = new Set(["turn", "tool", "decide", "fallback"]);

/** A worker step (`turn · tool · decide · fallback`), whatever its record carries. */
export function isWorkerStep(s: Pick<OpsTimelineStep, "kind">): boolean {
  return WORKER_KINDS.has(s.kind);
}

const spaced = (s: string) => s.replace(/_/g, " ");

/** "notify driver" for `messaging.notify_driver` or its wire name `messaging_notify_driver`. */
export function actionWords(capabilityOrTool: string): string {
  const key = ACTION_REGISTRY[capabilityOrTool] ? capabilityOrTool : Object.keys(ACTION_REGISTRY).find((k) => k.replace(/\./g, "_") === capabilityOrTool);
  return spaced(key ? key.slice(key.indexOf(".") + 1) : capabilityOrTool);
}

export interface FollowUpWorkerTurn {
  /** When the turn began (its first step). */
  at: string;
  /** The turn's sentences, in the order they happened (reads folded into one line where adjacent). */
  lines: string[];
  /** How it ended: a decision, the standard rule, or not yet (the run is mid-turn, or the record is cut). */
  ended: "decided" | "fell_back" | "open";
}

type Step = Pick<OpsTimelineStep, "kind" | "outcome" | "createdAt" | "holdReason"> & { worker?: OpsTimelineStep["worker"]; detail?: OpsTimelineStep["detail"] };

/** Is `s` a turn's first model call — the start of a new turn, never the middle of one? */
const opensTurn = (s: Step) => s.kind === "turn" && (s.worker?.round ?? 1) === 1;

/**
 * Where the run's history splits into turns and the engine's own rows: `[from, to)` ranges of `steps`, each either a
 * turn or a stretch of engine steps. A turn runs from its first worker step to its `decide` or `fallback`, and takes
 * in the engine steps written inside it — an action tool's `act` step lands between the tool call and the decision
 * (`runTurn.ts` calls `x.act` mid-turn). A turn that never ended (a crash, the record cut) stops before the next
 * engine step that no later step of the same turn follows.
 */
export function splitTurns(steps: readonly Step[]): { from: number; to: number; turn: boolean }[] {
  const out: { from: number; to: number; turn: boolean }[] = [];
  let i = 0;
  while (i < steps.length) {
    if (!isWorkerStep(steps[i]!)) {
      let j = i;
      while (j < steps.length && !isWorkerStep(steps[j]!)) j++;
      out.push({ from: i, to: j, turn: false });
      i = j;
      continue;
    }
    let j = i + 1;
    let end = j;
    if (steps[i]!.kind !== "decide" && steps[i]!.kind !== "fallback") {
      for (; j < steps.length; j++) {
        const s = steps[j]!;
        if (!isWorkerStep(s)) continue;
        if (opensTurn(s)) break;
        end = j + 1;
        if (s.kind === "decide" || s.kind === "fallback") break;
      }
    }
    out.push({ from: i, to: end, turn: true });
    i = end;
  }
  return out;
}

/**
 * The turns in `steps`, in words (`splitTurns` cuts them): a `decide` or `fallback` ends one, a first `turn` round
 * starts the next. An engine step inside a turn reads as its own row would ("Acted · would act").
 */
export function workerTurns(steps: readonly Step[], holdLabels: Readonly<Record<string, string>> = {}): FollowUpWorkerTurn[] {
  const turns: FollowUpWorkerTurn[] = [];
  let cur: FollowUpWorkerTurn | null = null;
  let reads: string[] | null = null;
  // The action line still waiting for its `act` step: where it is, and the action's words.
  let pending: { at: number; words: string } | null = null;
  const say = (line: string) => {
    reads = null;
    cur!.lines.push(line);
  };
  for (const s of steps) {
    if (!isWorkerStep(s)) {
      if (cur && cur.ended === "open") {
        if (s.kind === "act" && pending) {
          cur.lines[pending.at] = actionLine(pending.words, s, holdLabels);
          pending = null;
        } else say(runStepText({ ...s, wouldStop: s.detail?.wouldStop, woke: s.detail?.woke }, holdLabels));
      }
      continue;
    }
    pending = null;
    if (!cur || cur.ended !== "open" || (opensTurn(s) && cur.lines.length > 0)) {
      cur = { at: s.createdAt, lines: [], ended: "open" };
      reads = null;
      turns.push(cur);
    }
    const w = s.worker;
    if (s.kind === "tool" && w?.tool) {
      if (w.toolKind === "read") {
        const name = spaced(w.tool);
        if (reads) {
          if (!reads.includes(name)) reads.push(name);
          cur.lines[cur.lines.length - 1] = `Looked at: ${reads.join(", ")}`;
        } else {
          reads = [name];
          cur.lines.push(`Looked at: ${name}`);
        }
      } else if (s.outcome === "held" && w.heldBy) say(`Wanted to: ${actionWords(w.tool)} — not allowed: ${OPS_HARNESS_WORDS[w.heldBy]}`);
      else {
        const words = actionWords(w.capability ?? w.tool);
        say(`Did: ${words}`);
        pending = { at: cur.lines.length - 1, words };
      }
    } else if (s.kind === "decide" && w?.decision) {
      const d = w.decision;
      const why = d.outcome === "legit" && d.reason ? ` (${runHoldText(d.reason, holdLabels)})` : "";
      say(`Decided: ${FOLLOW_UP_DECIDE_LABELS[d.outcome]}${why} — “${d.summary}”`);
      if (d.outcome === "escalate" && d.reason) say(`Why a person: “${d.reason}”`);
      cur.ended = "decided";
    } else if (s.kind === "fallback") {
      const f = w?.fallback;
      const label = f ? FOLLOW_UP_TURN_FAILURE_LABELS[f.reason] : "The AI could not finish";
      say(f?.acted ? `${label} after it had acted; it checks again later rather than act twice.` : `${label}; the standard rule decided instead.`);
      cur.ended = "fell_back";
    }
  }
  return turns;
}

/** An action the worker asked for, said by what its `act` step recorded (`actOne`'s outcome). */
function actionLine(words: string, act: Step, holdLabels: Readonly<Record<string, string>>): string {
  switch (act.outcome) {
    case "acted":
      return `Did: ${words}`;
    case "would_act": {
      const stop = wouldStopText(act.detail?.wouldStop);
      return stop ? `Would have: ${words} — but it would have been stopped: ${stop}` : `Would have: ${words} — nothing sent (watch only)`;
    }
    case "awaiting_confirm":
      return `Asked a person to confirm: ${words}`;
    default:
      return `Tried to: ${words} — ${runStepText(act, holdLabels).split(" · ")[1]}`;
  }
}

/**
 * The problem a worker handed to a person, with its source and its words (plan §7.3, ORC-C5): the newest `decide:
 * escalate` in the run — who (`policyActorName` of the step's principal), why (its `reason`), and what it saw (its
 * `summary`). Null when no worker escalated this run; the case's source is the line's own (`caseFacts`).
 */
export function workerProblem(steps: readonly Pick<OpsTimelineStep, "kind" | "createdAt" | "principal" | "worker">[]): { by: string; words: string; summary: string; at: string } | null {
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]!;
    const d = s.kind === "decide" ? s.worker?.decision : null;
    if (d?.outcome !== "escalate") continue;
    return { by: s.principal?.startsWith("policy:") ? policyActorName(s.principal) : "Automatic check", words: d.reason ?? d.summary, summary: d.summary, at: s.createdAt };
  }
  return null;
}
