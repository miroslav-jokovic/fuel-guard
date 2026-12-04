import { describe, expect, it, vi } from "vitest";
import { opsDecideWireSchema } from "@silvicom/shared";
import { z } from "zod";
import { runToolTurn, strictToolSchema, TOOL_TURN_FALLBACK_BETA, type RunToolTurnInput, type TurnClient, type TurnRoundAi } from "./toolTurn.js";

const PRICE = { standard: { input: 4_000_000, output: 20_000_000, cacheRead: 200_000, cacheWrite: 5_000_000 }, long: { input: 4_000_000, output: 20_000_000, cacheRead: 200_000, cacheWrite: 5_000_000 }, longPromptFrom: Number.MAX_SAFE_INTEGER };

type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };
const reply = (content: Block[], o: { stop?: string; model?: string; iterations?: Array<{ type: string }> } = {}) => ({
  id: "msg", type: "message", role: "assistant", model: o.model ?? "claude-opus-5-5", content,
  stop_reason: o.stop ?? (content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn"),
  usage: { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 3000, cache_creation_input_tokens: 0, iterations: o.iterations ?? null },
});
const use = (id: string, name: string, input: unknown = {}): Block => ({ type: "tool_use", id, name, input });

function setup(responses: Array<ReturnType<typeof reply> | Error>, over: Partial<RunToolTurnInput> = {}) {
  const create = vi.fn(async () => {
    const r = responses.shift();
    if (!r) throw new Error("no more responses");
    if (r instanceof Error) throw r;
    return r;
  });
  const rounds: TurnRoundAi[] = [];
  const calls: Array<{ name: string; input: unknown }> = [];
  const input: RunToolTurnInput = {
    client: { beta: { messages: { create } } } as unknown as TurnClient,
    model: "claude-opus-5-5", effort: "medium", system: "You are the idling worker. Call decide last.", promptVersion: 1,
    opening: "Truck 412 has idled 25 minutes.",
    tools: [{ name: "vehicle_now", description: "d", inputSchema: { type: "object", properties: {}, additionalProperties: false } }],
    finalTool: "decide", maxToolCalls: 2,
    validateFinal: (x) => ((x as { outcome?: string }).outcome ? { ok: true, value: x } : { ok: false, error: "outcome is required" }),
    callTool: async (name, inp) => (calls.push({ name, input: inp }), { content: { facts: [] } }),
    onRound: async (ai) => void rounds.push(ai),
    prices: { "claude-opus-5-5": PRICE },
    now: (() => { let t = 0; return () => (t += 500); })(),
    ...over,
  };
  return { input, create, rounds, calls };
}

describe("runToolTurn (D-ORC66)", () => {
  it("asks with auto tool choice, strict tools, one cache breakpoint on the system, default fallbacks under their beta, 16000 tokens, 60 s and 2 retries", async () => {
    const s = setup([reply([use("a", "decide", { outcome: "waiting" })])]);
    await runToolTurn(s.input);
    const [body, opts] = s.create.mock.calls[0] as unknown as [Record<string, unknown>, Record<string, unknown>];
    expect(body).toMatchObject({ model: "claude-opus-5-5", max_tokens: 16000, tool_choice: { type: "auto" }, fallbacks: "default", betas: [TOOL_TURN_FALLBACK_BETA], output_config: { effort: "medium" } });
    expect((body.tools as Array<{ strict: boolean }>).every((t) => t.strict)).toBe(true);
    expect(JSON.stringify(body).match(/cache_control/g)).toHaveLength(1);
    expect((body.system as Array<{ cache_control?: unknown }>)[0]!.cache_control).toEqual({ type: "ephemeral" });
    expect(opts).toEqual({ timeout: 60000, maxRetries: 2 });
    expect(body).not.toHaveProperty("temperature");
  });

  it("reads, then decides: each tool call goes to the caller, and every round is recorded with its tokens, cost and latency", async () => {
    const s = setup([reply([use("a", "vehicle_now")]), reply([use("b", "decide", { outcome: "resolved" })])]);
    const out = await runToolTurn(s.input);
    expect(out).toEqual({ kind: "decided", decision: { outcome: "resolved" }, rounds: 2, toolCalls: 1 });
    expect(s.calls).toEqual([{ name: "vehicle_now", input: {} }]);
    expect(s.rounds).toHaveLength(2);
    // 1000 in × $4 + 3000 cache read × $0.20 + 200 out × $20, per million tokens, in micro-dollars.
    expect(s.rounds[0]).toMatchObject({ model: "claude-opus-5-5", requestedModel: "claude-opus-5-5", promptVersion: 1, inputTokens: 1000, cacheReadTokens: 3000, outputTokens: 200, costMicroUsd: 4000 + 600 + 4000, latencyMs: 500, stopReason: "tool_use", fellBack: false });
  });

  it("records the model that answered: a substitute is a fallback, and the rest of the turn asks it", async () => {
    const s = setup([reply([use("a", "vehicle_now")], { model: "claude-sonnet-5-5", iterations: [{ type: "fallback_message" }] }), reply([use("b", "decide", { outcome: "waiting" })], { model: "claude-sonnet-5-5" })]);
    await runToolTurn(s.input);
    expect(s.rounds[0]).toMatchObject({ model: "claude-sonnet-5-5", requestedModel: "claude-opus-5-5", fellBack: true });
    expect((s.create.mock.calls[1] as unknown as [Record<string, unknown>])[0].model).toBe("claude-sonnet-5-5");
  });

  it("a refusal, a cut-off answer, words with no decide, and an API error are each a failed turn (D-ORC54)", async () => {
    expect((await runToolTurn(setup([reply([{ type: "text", text: "" }], { stop: "refusal" })]).input))).toMatchObject({ kind: "failed", reason: "refusal" });
    expect((await runToolTurn(setup([reply([{ type: "text", text: "…" }], { stop: "max_tokens" })]).input))).toMatchObject({ kind: "failed", reason: "max_tokens" });
    expect((await runToolTurn(setup([reply([{ type: "text", text: "The truck is fine." }])]).input))).toMatchObject({ kind: "failed", reason: "no_decide" });
    const err = setup([new Error("529 overloaded")]);
    expect(await runToolTurn(err.input)).toMatchObject({ kind: "failed", reason: "api_error", rounds: 0, detail: "529 overloaded" });
    expect(err.rounds).toHaveLength(0);
  });

  it("a decide that fails its schema is returned to the model once; twice is a failed turn (D-ORC47)", async () => {
    const once = setup([reply([use("a", "decide", {})]), reply([use("b", "decide", { outcome: "waiting" })])]);
    expect(await runToolTurn(once.input)).toMatchObject({ kind: "decided", decision: { outcome: "waiting" } });
    const msgs = (once.create.mock.calls[1] as unknown as [{ messages: Array<{ content: unknown }> }])[0].messages;
    expect(JSON.stringify(msgs.at(-1))).toContain("outcome is required");
    const twice = setup([reply([use("a", "decide", {})]), reply([use("b", "decide", {})])]);
    expect(await runToolTurn(twice.input)).toMatchObject({ kind: "failed", reason: "decide_invalid", detail: "outcome is required" });
  });

  it("past maxToolCalls a call is refused and the model is told to decide; it is never run", async () => {
    const s = setup([reply([use("a", "vehicle_now"), use("b", "vehicle_now")]), reply([use("c", "vehicle_now")]), reply([use("d", "decide", { outcome: "escalate" })])]);
    const out = await runToolTurn(s.input);
    expect(out).toMatchObject({ kind: "decided", toolCalls: 2 });
    expect(s.calls).toHaveLength(2);
    const msgs = (s.create.mock.calls[2] as unknown as [{ messages: Array<{ content: unknown }> }])[0].messages;
    expect(JSON.stringify(msgs.at(-1))).toContain("used all 2 tool calls");
  });

  it("a model that never decides is stopped: rounds are bounded", async () => {
    const forever = Array.from({ length: 20 }, (_, i) => reply([use(`x${i}`, "vehicle_now")]));
    const s = setup(forever);
    expect(await runToolTurn(s.input)).toMatchObject({ kind: "failed", reason: "no_decide", rounds: 5 });
  });

  it("a turn past its deadline asks no further round and fails `deadline`; each request carries the deadline as its abort signal", async () => {
    const forever = Array.from({ length: 20 }, (_, i) => reply([use(`x${i}`, "vehicle_now")]));
    const s = setup(forever, { deadlineMs: 3000, maxToolCalls: 20 });
    const out = await runToolTurn(s.input);
    expect(out).toMatchObject({ kind: "failed", reason: "deadline" });
    expect(out.rounds).toBeLessThan(5);
    const opts = (s.create.mock.calls[0] as unknown as [unknown, { signal?: AbortSignal }])[1];
    expect(opts.signal).toBeInstanceOf(AbortSignal);
  });

  it("an action that ends the run stops the turn there; nothing after it runs", async () => {
    const s = setup([reply([use("a", "vehicle_now"), use("b", "vehicle_now")])], { callTool: async (n, i) => (s.calls.push({ name: n, input: i }), { content: {}, stop: true }) });
    expect(await runToolTurn(s.input)).toEqual({ kind: "stopped", rounds: 1, toolCalls: 1 });
    expect(s.calls).toHaveLength(1);
  });

  it("a tool that throws is an error result the model reads, not a crash", async () => {
    const s = setup([reply([use("a", "vehicle_now")]), reply([use("b", "decide", { outcome: "waiting" })])], { callTool: async () => { throw new Error("samsara down"); } });
    expect(await runToolTurn(s.input)).toMatchObject({ kind: "decided" });
    const msgs = (s.create.mock.calls[1] as unknown as [{ messages: Array<{ content: Array<{ is_error?: boolean; content: string }> }> }])[0].messages;
    expect(msgs.at(-1)!.content[0]).toMatchObject({ is_error: true, content: JSON.stringify({ error: "samsara down" }) });
  });
});

describe("strictToolSchema (D-ORC66: within strict's limits, Zod validates after)", () => {
  it("derives a closed schema from Zod; an int's implied safe-integer range is not a limit", () => {
    const s = strictToolSchema(z.object({ minutes: z.number().int() }).strict(), "t");
    expect(s).toEqual({ type: "object", properties: { minutes: { type: "integer" } }, required: ["minutes"], additionalProperties: false });
    expect(() => strictToolSchema(z.object({ minutes: z.number().int().min(1) }).strict(), "t")).toThrow('properties.minutes uses "minimum"');
  });
  it("refuses a keyword strict tools reject, naming where", () => {
    expect(() => strictToolSchema(z.object({ summary: z.string().max(400) }).strict(), "decide")).toThrow('tool decide: properties.summary uses "maxLength"');
  });
  it("takes the contract's decide as ONE object, the only top-level shape the API accepts", () => {
    const s = strictToolSchema(opsDecideWireSchema, "decide");
    expect(s.type).toBe("object");
    expect(s).not.toHaveProperty("anyOf");
    expect(s).not.toHaveProperty("oneOf");
  });
  it("refuses a top-level union, which the API answers with a 400 on every call", () => {
    const union = z.discriminatedUnion("k", [z.object({ k: z.literal("a") }).strict(), z.object({ k: z.literal("b") }).strict()]);
    expect(() => strictToolSchema(union, "t")).toThrow("one object at the top");
  });
  it("refuses an open object", () => {
    expect(() => strictToolSchema(z.looseObject({ a: z.string() }), "t")).toThrow("open object");
  });
});
