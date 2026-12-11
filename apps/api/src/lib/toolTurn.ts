// One bounded tool loop: the AI worker's turn (OPERATIONS-ORCHESTRATOR-PLAN v2 ORC-W1, D-ORC47, D-ORC66).
//
// Built on Ask 360's loop (`modules/insights/askData.ts`, the manual Messages loop that has answered in production
// since F21), NOT on `callForcedTool`: a worker reads, acts and reads again before it decides, which a forced
// single call cannot do. This file knows nothing of playbooks, runs or the harness — it asks the model, hands each
// tool call to the caller, and returns how the turn ended. The caller (`modules/ops/turn/`) decides what a tool
// does, records every round, and owns the fallback (D-ORC54).
//
// The request, each setting ruled in D-ORC66:
// - `tool_choice: auto`. Opus 5.5 answers a forced choice with a 400; the caller's system prompt names the final
//   tool, and a turn that ends without it is a failure (`no_decide`), never a guess.
// - `strict: true` on every tool. `strictToolSchema` derives each schema from its Zod source and REFUSES a keyword
//   strict tools reject (minLength, maximum …) rather than dropping it: the Zod schema validates after the call.
// - ONE cache breakpoint, on the system block: tools render before system, so it caches both, and the round's
//   growing history stays uncached by design (a turn is a few rounds; the prefix is the cost).
// - `fallbacks: "default"` under `server-side-fallback-2026-07-01`: when the chosen model declines, Anthropic's
//   default substitute answers. `response.model` is recorded, never assumed. Once a substitute has answered, the
//   rest of the turn asks THAT model: Opus 5.5's thinking blocks are bound to the model that wrote them, so going
//   back mid-turn would hand one model another's reasoning.
// - non-streaming (no reader waits on words), `max_tokens` 16000, a 60 s timeout and 2 retries per request.
// - `stop_reason` `refusal` or `max_tokens` ends the turn as that failure; so does an API error after retries.
import type Anthropic from "@anthropic-ai/sdk";
import { requestCostMicroUsd, type AiEffort, type ModelPrice, type OpsTurnAi, type OpsTurnFailure } from "@silvicom/shared";
import { z } from "zod";

export const TOOL_TURN_MAX_TOKENS = 16_000;
export const TOOL_TURN_TIMEOUT_MS = 60_000;
export const TOOL_TURN_MAX_RETRIES = 2;
export const TOOL_TURN_FALLBACK_BETA = "server-side-fallback-2026-07-01";

type JsonSchema = Record<string, unknown>;

/** Keywords strict tools refuse. A schema carrying one is a defect in its source, not something to strip. */
const STRICT_REFUSED = ["minLength", "maxLength", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "pattern", "minItems", "maxItems", "uniqueItems", "minProperties", "maxProperties"] as const;

/** A Zod schema as a strict tool's `input_schema`: every object closed, nothing strict would reject. Throws if not. */
export function strictToolSchema(schema: z.ZodType, name: string): JsonSchema {
  const json = z.toJSONSchema(schema) as JsonSchema;
  delete json.$schema;
  // The Messages API takes a tool input only as an OBJECT at the top: a union there ("anyOf"/"oneOf") is refused with
  // a 400, so every turn would fail `api_error`. Refused here, where a unit test sees it, not on the first real call
  // (2026-12-04: decide's union was, and every real turn fell back to the code rule).
  if (json.type !== "object") throw new Error(`tool ${name}: its input must be one object at the top, not ${json.anyOf || json.oneOf ? "a union" : String(json.type)} — the API refuses anything else`);
  const walk = (node: unknown, path: string): void => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) return node.forEach((n, i) => walk(n, `${path}[${i}]`));
    const o = node as JsonSchema;
    // A discriminated union renders as `oneOf`, which strict tools do not take; its branches are told apart by a
    // `const`, so `anyOf` (which they do take) means the same.
    if ("oneOf" in o) {
      o.anyOf = o.oneOf;
      delete o.oneOf;
    }
    // Zod writes `.int()` as the safe-integer range: implied by "integer", not a limit anyone chose.
    if (o.type === "integer" && o.minimum === Number.MIN_SAFE_INTEGER) delete o.minimum;
    if (o.type === "integer" && o.maximum === Number.MAX_SAFE_INTEGER) delete o.maximum;
    for (const k of STRICT_REFUSED) if (k in o) throw new Error(`tool ${name}: ${path || "input"} uses "${k}", which strict tools refuse — validate it in Zod after the call instead`);
    if (o.type === "object" && o.additionalProperties !== false) throw new Error(`tool ${name}: ${path || "input"} is an open object; strict tools need additionalProperties false (z.object(...).strict())`);
    for (const [k, v] of Object.entries(o)) walk(v, path ? `${path}.${k}` : k);
  };
  walk(json, "");
  return json;
}

export interface TurnTool {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

/** What the caller answers for one tool call. `stop` ends the turn there: the run has been settled by the action path. */
export interface TurnToolAnswer {
  content: unknown;
  isError?: boolean;
  stop?: boolean;
}

/** One model round's usage, as `ops_playbook_steps.ai` stores it (D-ORC67). */
export type TurnRoundAi = OpsTurnAi;

export type RunToolTurnResult =
  | { kind: "decided"; decision: unknown; rounds: number; toolCalls: number }
  /** The caller's action path ended the run mid-turn (a hold, a wait for a person, a deferral). */
  | { kind: "stopped"; rounds: number; toolCalls: number }
  | { kind: "failed"; reason: OpsTurnFailure; rounds: number; toolCalls: number; detail?: string };

/** The one method used, so a test hands in a fake. Beta, because `fallbacks` and its header are beta. */
export type TurnClient = { beta: { messages: Pick<Anthropic["beta"]["messages"], "create"> } };


type FinalVerdict = { ok: true; value: unknown } | { ok: false; error: string };
export interface RunToolTurnInput {
  client: TurnClient;
  model: string;
  effort: AiEffort;
  system: string;
  promptVersion: number;
  /** The run's situation in words: the first user message. Everything else the model reads through tools. */
  opening: string;
  tools: readonly TurnTool[];
  /** The tool that ends the turn (`decide`). Its input is validated by `validateFinal` before it counts. */
  finalTool: string;
  /** Tool calls allowed before the final one (D-ORC47's `maxToolCalls`). */
  maxToolCalls: number;
  // May be async (D-RW79): a worker can confirm a `legit` close against the database before it counts.
  validateFinal(input: unknown): FinalVerdict | Promise<FinalVerdict>;
  callTool(name: string, input: unknown): Promise<TurnToolAnswer>;
  /** Called after EVERY model response, before any of its tools run: the caller records the round (D-ORC67). */
  onRound(ai: TurnRoundAi): Promise<void>;
  /** List price per served model; an unlisted model is priced at the requested model's card. */
  prices: Readonly<Record<string, ModelPrice>>;
  /**
   * Wall-clock budget for the whole turn, retries included. Past it no further round is asked and the turn fails
   * `deadline`; a request in flight is aborted at it. The caller sizes it under its claim's lease (audit 2026-12-04).
   */
  deadlineMs?: number;
  now?: () => number;
}

/** True when a substitute answered: the served model differs, or the usage names a fallback iteration. */
function fellBack(resp: Anthropic.Beta.BetaMessage, requested: string): boolean {
  const iterations = (resp.usage as { iterations?: Array<{ type?: string }> | null }).iterations ?? [];
  return resp.model !== requested || iterations.some((i) => i.type === "fallback_message");
}

export async function runToolTurn(t: RunToolTurnInput): Promise<RunToolTurnResult> {
  const now = t.now ?? Date.now;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: t.opening }];
  const tools = t.tools.map((x) => ({ name: x.name, description: x.description, input_schema: x.inputSchema as Anthropic.Beta.BetaTool.InputSchema, strict: true }));
  let model = t.model;
  let toolCalls = 0;
  let badFinals = 0;
  let rounds = 0;
  // Every non-final call past the budget is refused and the model is told to decide; this many rounds bounds it.
  const maxRounds = t.maxToolCalls + 3;
  const turnStart = now();
  const remaining = () => (t.deadlineMs === undefined ? Number.POSITIVE_INFINITY : t.deadlineMs - (now() - turnStart));

  while (rounds < maxRounds) {
    if (remaining() <= 0) return { kind: "failed", reason: "deadline", rounds, toolCalls };
    let resp: Anthropic.Beta.BetaMessage;
    const startedAt = now();
    const left = remaining();
    try {
      resp = await t.client.beta.messages.create(
        {
          model,
          max_tokens: TOOL_TURN_MAX_TOKENS,
          output_config: { effort: t.effort },
          system: [{ type: "text", text: t.system, cache_control: { type: "ephemeral" } }],
          tools,
          tool_choice: { type: "auto" },
          messages: [...messages],
          betas: [TOOL_TURN_FALLBACK_BETA],
          fallbacks: "default",
        },
        // The signal bounds the request WITH its retries; the timeout bounds each attempt.
        { timeout: TOOL_TURN_TIMEOUT_MS, maxRetries: TOOL_TURN_MAX_RETRIES, ...(Number.isFinite(left) ? { signal: AbortSignal.timeout(Math.max(1, Math.round(left))) } : {}) },
      );
    } catch (e) {
      if (remaining() <= 0) return { kind: "failed", reason: "deadline", rounds, toolCalls };
      return { kind: "failed", reason: "api_error", rounds, toolCalls, detail: e instanceof Error ? e.message : String(e) };
    }
    rounds += 1;
    const u = resp.usage;
    const price = t.prices[resp.model] ?? t.prices[t.model];
    const ai: TurnRoundAi = {
      model: resp.model,
      requestedModel: t.model,
      promptVersion: t.promptVersion,
      inputTokens: u.input_tokens,
      cacheReadTokens: u.cache_read_input_tokens ?? 0,
      cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
      outputTokens: u.output_tokens,
      costMicroUsd: price ? requestCostMicroUsd(price, u) : 0,
      latencyMs: Math.max(0, Math.round(now() - startedAt)),
      stopReason: resp.stop_reason ?? "unknown",
      fellBack: fellBack(resp, t.model),
      toolErrors: 0,
    };
    await t.onRound(ai);
    model = resp.model; // sticky after a fallback, see the header

    if (resp.stop_reason === "refusal") return { kind: "failed", reason: "refusal", rounds, toolCalls };
    if (resp.stop_reason === "max_tokens") return { kind: "failed", reason: "max_tokens", rounds, toolCalls };
    const uses = resp.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
    if (uses.length === 0) return { kind: "failed", reason: "no_decide", rounds, toolCalls };

    messages.push({ role: "assistant", content: resp.content as Anthropic.Beta.BetaContentBlockParam[] });
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    let decided: unknown = undefined;
    for (const tu of uses) {
      const reply = (content: unknown, isError = false) => results.push({ type: "tool_result", tool_use_id: tu.id, content: JSON.stringify(content), ...(isError ? { is_error: true } : {}) });
      if (tu.name === t.finalTool) {
        const v = await t.validateFinal(tu.input);
        if (v.ok) {
          decided = v.value;
          continue;
        }
        badFinals += 1;
        if (badFinals >= 2) return { kind: "failed", reason: "decide_invalid", rounds, toolCalls, detail: v.error };
        reply({ error: v.error }, true);
        continue;
      }
      if (toolCalls >= t.maxToolCalls) {
        reply({ error: `You have used all ${t.maxToolCalls} tool calls for this turn. Call ${t.finalTool} now.` }, true);
        continue;
      }
      toolCalls += 1;
      let answer: TurnToolAnswer;
      try {
        answer = await t.callTool(tu.name, tu.input);
      } catch (e) {
        answer = { content: { error: e instanceof Error ? e.message : "tool failed" }, isError: true };
      }
      if (answer.stop) return { kind: "stopped", rounds, toolCalls };
      reply(answer.content, answer.isError ?? false);
    }
    // A decide beside other calls counts once those calls have run: the model saw nothing they returned, but each
    // went through the same path and is on the record.
    if (decided !== undefined) return { kind: "decided", decision: decided, rounds, toolCalls };
    messages.push({ role: "user", content: results });
  }
  return { kind: "failed", reason: "no_decide", rounds, toolCalls };
}
