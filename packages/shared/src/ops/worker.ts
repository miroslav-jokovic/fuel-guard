import { z } from "zod";
import type { ActionApproval } from "../capabilities/action.js";
import type { ModelPrice } from "../assistantUsage.js";
import type { PlaybookContract } from "./playbookContract.js";
import { HOS_FRESH_MS, POSITION_FRESH_MS, SAME_PLACE_METERS } from "../idleTexts.js";
import { SEND_WINDOW_END_HOUR, SEND_WINDOW_START_HOUR } from "../smsQuietHours.js";

/** D-ORC52/D-ORC70: a worker's message, slots filled, is at most this long — two SMS segments' worth. */
export const OPS_MESSAGE_MAX = 320;
/**
 * D-ORC52: text that came from outside — a driver, a shop, Samsara's geocoder — reaches the model inside a marked
 * block, so it reads as data and never as an instruction. One marker for every worker, so a prompt names it once.
 * `<<` and `>>` are removed from the content, so the content cannot close the block or open another.
 */
export function opsDataBlock(source: string, text: string): string {
  return `<<data from=${source.replace(/[^a-z0-9_.-]/gi, "")}>>${text.replace(/<<|>>/g, "")}<</data>>`;
}

// The figures the harness words say, built from the rules that enforce them (D-ORC112: a restated figure drifts).
const HOS_FRESH_MIN = HOS_FRESH_MS / 60_000;
const SEND_WINDOW = `${SEND_WINDOW_START_HOUR}:00–${SEND_WINDOW_END_HOUR}:00`;

/**
 * The AI worker's contract (OPERATIONS-ORCHESTRATOR-PLAN v2 ORC-W1; D-ORC46–D-ORC54, D-ORC62, D-ORC65–D-ORC71).
 * Published types-first, before the engine, so lane P (the idling worker, I1) and lane V (the call channel, V1) build
 * against one shape while lane K builds the loop. Nothing here runs a model or writes a row.
 *
 * ── The turn, in one paragraph ────────────────────────────────────────────────────────────────────────────────
 * A run the deterministic rails do NOT hold (D-ORC68) wakes the worker. One TURN is one bounded tool loop
 * (`runToolTurn`, lib, D-ORC66): the model reads facts with READ tools, asks for ACTIONS (each passes the harness,
 * D-ORC51, in `OPS_HARNESS_CHECKS` order, and goes through the runner's one action path, `actOne`, D-ORC62), and ends
 * with exactly one `decide` call. Every model call is a `turn` step carrying `OpsTurnAi` on `ops_playbook_steps.ai`
 * (D-ORC67); every tool call is a `tool` step; the end is a `decide` step; a turn that cannot finish is a
 * `fallback` step and the card's code rule decides instead (D-ORC54). Those four kinds exist in the database from
 * migration 0714 (W1a, D-ORC63); no code writes them before 0714 is on production.
 */

// ─── Step kinds the turn writes (0714) ───────────────────────────────────────────────────────────────────────

/** The worker's own step kinds. `OPS_STEP_KINDS` (actionState.ts) holds all twelve; these are its turn half. */
export const OPS_TURN_STEP_KINDS = ["turn", "tool", "decide", "fallback"] as const;
export type OpsTurnStepKind = (typeof OPS_TURN_STEP_KINDS)[number];

// ─── The harness (D-ORC51) ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Every ACTION call passes these, in this order; the first that says no wins, and its key is the held step's
 * `hold_reason` (0691's meaning of `held`, so 0714 needed no new outcome). The model is told which check said no,
 * in words (`OPS_HARNESS_WORDS`), and may choose something else in the same turn.
 */
export const OPS_HARNESS_CHECKS = [
  "tool_not_on_card", // the card does not list the tool (D-ORC46: the prompt is never the boundary)
  "wrong_subject", // the call names another truck/driver than the problem's (D-ORC49)
  "switched_off", // the worker's switch, or the org/global kill switch (0700), reads off
  "stale_data", // a fact the action rests on is older than its bound, or its source's breaker is open (D-ORC6/36)
  "position_stale", // the truck's live-map row, read again at the action, is missing or older than POSITION_FRESH_MS (D-ORC118)
  "position_changed", // that row puts the truck more than SAME_PLACE_METERS from where the decision did (D-ORC118)
  "driving", // fresh HOS says driving — or HOS older than `HOS_FRESH_MS`, which is unknown and holds (D-ORC71)
  "duty_disagree", // the live HOS clock and the ELD log disagree on duty status; neither is acted on alone (D-ORC118)
  "in_shop", // the unit is in the shop or inactive (D-ORC35)
  "no_consent", // no grant for the channel, or an opt-out on it (D-ORC72/73)
  "quiet_hours", // outside `SEND_WINDOW` at the truck's location, for SMS and calls (D-ORC74) — deferred, not refused
  "limit_reached", // per-driver or per-org daily limit (D-ORC11)
  "frame_failed", // the message fails its frame: a digit outside a slot, a foreign link, over `OPS_MESSAGE_MAX` (D-ORC52/70)
  "already_done", // the same action tool already ran this cycle (D-ORC62's idempotency key)
  "needs_approval", // an `approve`-class action: prepared and waiting for a person (D-ORC65)
] as const;
export type OpsHarnessCheck = (typeof OPS_HARNESS_CHECKS)[number];

/** Each check in the words the model and the desk timeline read. Keys are exactly `OPS_HARNESS_CHECKS`. */
export const OPS_HARNESS_WORDS: Readonly<Record<OpsHarnessCheck, string>> = {
  tool_not_on_card: "That tool is not one this worker may use.",
  wrong_subject: "That names a different truck or driver than this problem's.",
  switched_off: "This worker is switched off for now; nothing may be sent.",
  stale_data: "The facts this rests on are too old to act on; read them again or wait.",
  position_stale: `The truck's position, read again just now, is missing or more than ${POSITION_FRESH_MS / 1000} seconds old; nothing may be done on where it was. Wait and look again.`,
  position_changed: `The truck has moved more than ${SAME_PLACE_METERS} metres from where these facts put it; they no longer describe it. Wait and look again.`,
  driving: `The driver is driving, or their duty status is not known in the last ${HOS_FRESH_MIN} minutes; nothing may reach them now.`,
  duty_disagree: "The driver's live duty clock and their logbook disagree about their duty status right now; nothing may reach them until they agree. Wait and look again.",
  in_shop: "The truck is in the shop or not in service.",
  no_consent: "The driver has not agreed to this channel, or asked to stop it.",
  quiet_hours: `It is outside ${SEND_WINDOW} where the truck is; the message waits until then.`,
  limit_reached: "The daily limit for this driver or this company is reached.",
  frame_failed: `The message breaks the message rules: figures only through slots, our links only, ${OPS_MESSAGE_MAX} characters at most.`,
  already_done: "That was already done in this turn.",
  needs_approval: "That needs a person's approval; it is prepared and waiting on the desk.",
};

/** Risk class = the action's `approval` (D-ORC65): `auto` runs inside the harness, `approve` waits for a person. */
export type OpsWorkerRiskClass = "auto" | "approve";
export const opsWorkerRiskClass = (approval: ActionApproval): OpsWorkerRiskClass => (approval === "none" ? "auto" : "approve");

// ─── decide (the one call that ends a turn) ────────────────────────────────────────────────────────────────────

/**
 * The turn's ending (§3: resolved · waiting(n min) · escalate · legit-close). Strict-tool friendly: no
 * `minLength`/`maximum` in the wire schema — the bounds below are Zod's, checked after the call (D-ORC66).
 * - `resolved` must cite a fact read AFTER the last action showing the condition gone (D-ORC69), by id.
 * - `legit` must give a reason from the card's own list (`legitReasons`) and the facts behind it (D-ORC69).
 * - `waiting` is clamped into the card's `recheckMin` by the harness, never trusted as given.
 * A driver's words never close a problem; they wake the worker.
 */
const factIds = z.array(z.string().min(1)).min(1);
export const opsDecideSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("resolved"), factIds, summary: z.string().min(1).max(400) }),
  z.object({ outcome: z.literal("waiting"), minutes: z.number().int().min(1), summary: z.string().min(1).max(400) }),
  z.object({ outcome: z.literal("escalate"), reason: z.string().min(1).max(400), summary: z.string().min(1).max(400) }),
  z.object({ outcome: z.literal("legit"), reason: z.string().min(1), factIds, summary: z.string().min(1).max(400) }),
]);
export type OpsDecide = z.infer<typeof opsDecideSchema>;

export const OPS_DECIDE_OUTCOMES = ["resolved", "waiting", "escalate", "legit"] as const;

/**
 * `decide` as the model is SHOWN it (D-ORC66): ONE object — the outcome, a summary, and every branch's own field,
 * nullable — without the bounds strict tools refuse (`min`, `max`, `minLength`). What the model returns is then held
 * to `opsDecideSchema`, which reads the branch from `outcome` and drops the nulls the others carry; a miss goes back
 * to it once and a second miss is a failed turn (D-ORC47).
 *
 * Not a union (lane P for RED, 2026-12-04): the four branches rendered as a top-level `anyOf`, and the Messages API
 * refuses that for a tool's input ("input_schema.type: Field required"; wrapped in an object, "does not support oneOf,
 * allOf, or anyOf at the top level"). Every real turn failed `api_error` and fell back to the code rule; the unit
 * tests' scripted client never sent the schema anywhere. Measured against the API with this shape: both a `waiting`
 * and an `escalate` came back and passed `opsDecideSchema`.
 */
export const opsDecideWireSchema = z
  .object({
    outcome: z.enum(OPS_DECIDE_OUTCOMES),
    summary: z.string(),
    minutes: z.number().int().nullable(),
    reason: z.string().nullable(),
    factIds: z.array(z.string()).nullable(),
  })
  .strict();

/**
 * The run's hold reason when a worker's `decide: escalate` hands the problem to a person (ORC-W1). The desk should
 * read it as it reads `attempts_exhausted` — rung 1 due at once, the case RED — and that rule is lane C's
 * (`followUpEscalation.ts`, `followUpCaseColour.ts`, handed over in orchestrator-log 2026-12-04-orc-w1-turn.md).
 * Until it lands, an escalated run's case escalates at its rung's own minutes.
 */
export const OPS_WORKER_ESCALATED = "worker_escalated";

/** Why a turn did not end in a valid `decide` — each sends the run to the card's fallback rule (D-ORC54). */
export const OPS_TURN_FAILURES = [
  "refusal", // stop_reason refusal on every model in the fallback chain
  "max_tokens",
  "no_decide", // the turn ended, or used its `maxToolCalls`, without calling decide
  "decide_invalid", // decide failed its schema twice
  "budget", // the org's AI budget for today is spent (D-ORC67)
  "api_error", // outage, timeout after retries
  "no_api_key", // ANTHROPIC_API_KEY missing on this host
  "deadline", // the turn used its wall-clock budget (OPS_TURN_DEADLINE_MS), so its run cannot outlive the claim's lease
] as const;
export type OpsTurnFailure = (typeof OPS_TURN_FAILURES)[number];

// ─── Tools ─────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A READ tool (`packages/shared/src/ops/tools/`, D-ORC49): org- AND subject-scoped by the harness, never by the
 * model; returns facts with their ids and ages so `decide` can cite them and the stale check can judge them. Where
 * an Ask 360 dataset already answers, the tool is built on that dataset's reader (D-AIN13), never a copy.
 */
export interface OpsFact {
  /** Stable within the turn; what `decide.factIds` cites. */
  id: string;
  /** What it says, for the model, in words. */
  text: string;
  /** When the source observed it (ISO). The age the stale check reads. */
  observedAt: string;
  source: string;
  /** Machine value, for slots and rails (minutes idled, °F, …). */
  value?: string | number | boolean | null;
}
export interface OpsReadToolResult {
  facts: OpsFact[];
}
export interface OpsReadToolDef<TInput = unknown> {
  key: string;
  /** What the model reads; 3–4 sentences: what it returns, when to use it, what it does not cover. */
  description: string;
  input: z.ZodType<TInput>;
}

/**
 * An ACTION tool is an `ACTION_REGISTRY` key (D-ORC13), passed through the harness and `actOne`. Its outcome per
 * channel (D-ORC65): `messaging.notify_driver` reports app and SMS separately; the problem counts as reached if
 * either sent.
 */
export const OPS_CHANNEL_OUTCOMES = ["sent", "held", "refused"] as const;
export interface OpsChannelOutcome {
  channel: "app" | "sms" | "call";
  outcome: (typeof OPS_CHANNEL_OUTCOMES)[number];
  /** An `OpsHarnessCheck` or the channel's own reason, for held/refused. */
  reason?: string;
}

/** The `tool` step's `detail`: what was asked, and what the harness and the executor said. */
export interface OpsToolStepDetail {
  playbook: string;
  tool: string;
  kind: "read" | "action";
  input: unknown;
  /** Set when the harness said no; also the step's `hold_reason`. */
  held?: OpsHarnessCheck;
  /** Facts returned (read) — ids only here; the full facts are hashed into `facts_hash`. */
  factIds?: string[];
  channels?: OpsChannelOutcome[];
  actionId?: string;
}

// ─── The card (D-ORC48) ────────────────────────────────────────────────────────────────────────────────────────

export const OPS_WORKER_EFFORTS = ["low", "medium", "high"] as const;

/** A message slot the harness fills from facts the turn read (D-ORC70): `{truck}`, `{minutes}`, `{place}` … */
export interface OpsMessageSlot {
  name: string;
  /** Which fact `source`/key fills it; the model never writes the figure. */
  fromFact: string;
}

export interface OpsWorkerCard<TFacts = unknown, THold extends string = string, TSignal = unknown>
  extends PlaybookContract<TFacts, THold, TSignal> {
  /** One sentence: what "solved" means for this worker. */
  goal: string;
  /** `prompt.v<N>.md` beside the runtime; the version is recorded on every turn step. */
  prompt: { file: string; version: number };
  /** Read tool keys and `ACTION_REGISTRY` keys this worker may call; anything else is `tool_not_on_card`. */
  tools: { read: readonly string[]; action: readonly string[] };
  effort: (typeof OPS_WORKER_EFFORTS)[number];
  /** Most tool calls in one turn, `decide` excluded (D-ORC47; default 8). */
  maxToolCalls: number;
  /** The worker's chosen wait is clamped into this (D-ORC54). */
  recheckMin: { min: number; max: number };
  /** The fixed reasons `decide: legit` may give (D-ORC69); for idling, derived from IDLE-TEXTS' ruled holds. */
  legitReasons: readonly string[];
  slots: readonly OpsMessageSlot[];
  /** Driver channels, in the order they are tried together (D-ORC55): app + SMS, then a call. */
  channels: readonly ("app" | "sms" | "call")[];
}

export const OPS_DEFAULT_MAX_TOOL_CALLS = 8;


// ─── Cost and the metric line (D-ORC67, D-ORC77a) ──────────────────────────────────────────────────────────────

/** `ops_playbook_steps.ai` on a `turn` step (column since 0691, first written by W1). */
export const opsTurnAiSchema = z.object({
  /** `response.model` — a fallback model may have answered. */
  model: z.string(),
  requestedModel: z.string(),
  promptVersion: z.number().int().min(1),
  inputTokens: z.number().int().min(0),
  cacheReadTokens: z.number().int().min(0),
  cacheWriteTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  costMicroUsd: z.number().int().min(0),
  latencyMs: z.number().int().min(0),
  stopReason: z.string(),
  /** True when the served model differs from the requested one (server-side fallback, D-ORC66). */
  fellBack: z.boolean(),
  toolErrors: z.number().int().min(0),
});
export type OpsTurnAi = z.infer<typeof opsTurnAiSchema>;

/** The workers' model (D-ORC53, Q-ORC35: Opus 5.5 at the card's effort). One name, read by the runner's wiring. */
export const OPS_WORKER_MODEL = "claude-opus-5-5";

/**
 * Anthropic list prices for the workers' model, read 2026-12-04 from the claude-api skill's model table: Claude Opus
 * 5.5 $4 / $20 per MTok, cache reads $0.20, 5-minute cache writes 1.25× input. No long-prompt card (one price across
 * its 1M context). An estimate of the invoice, as `ASSISTANT_MODEL_PRICES` is; the turn steps keep the tokens.
 */
export const OPS_WORKER_MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  [OPS_WORKER_MODEL]: {
    standard: { input: 4_000_000, output: 20_000_000, cacheRead: 200_000, cacheWrite: 5_000_000 },
    long: { input: 4_000_000, output: 20_000_000, cacheRead: 200_000, cacheWrite: 5_000_000 },
    longPromptFrom: Number.MAX_SAFE_INTEGER,
  },
};

/** The org's daily AI ceiling (D-ORC53 recommendation, $25/org/day); the harness reads it, a card may lower it. */
export const OPS_AI_DAILY_BUDGET_MICRO_USD = 25_000_000;
/** D-ORC77b alarm thresholds. */
export const OPS_TURN_ALARMS = { fallbackRatePerHour: 0.2, budgetShare: 0.8, p95LatencyMs: 60_000 } as const;
