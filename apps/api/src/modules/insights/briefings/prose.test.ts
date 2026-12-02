import { describe, expect, it, vi } from "vitest";
import { AI_MODELS } from "@silvicom/shared";
import type { MessagesClient } from "../../../lib/anthropic.js";
import { BRIEFING_PROMPT_VERSION, writeBriefingProse } from "./prose.js";

/**
 * ORC-R1 / D-ORC23 — the model writes around the figures, schema-validated, and every way it can fail
 * sends the plain text instead of holding the briefing.
 */
const FACTS = ["Period: Tuesday 12/01/2026.", "Idling: 412.3 h idle, of which 120.5 h avoidable, $8,211, on 151 of 195 trucks judged.", "Follow-ups: 20 open (12 maintenance, 3 safety, 5 route)."];

const answering = (content: unknown[], stop = "tool_use"): MessagesClient => ({
  messages: { create: vi.fn(async () => ({ id: "req_1", stop_reason: stop, content, usage: { input_tokens: 300, output_tokens: 80 } })) as never },
});
const tool = (input: unknown) => [{ type: "tool_use", id: "t1", name: "write_briefing_summary", input }];

describe("writeBriefingProse", () => {
  it("uses the model's paragraphs when they quote only the facts' numbers, and records how they were made", async () => {
    const client = answering(tool({ paragraphs: ["Idling was 412.3 h, with $8,211 avoidable.", "20 follow-ups are open."] }));
    const out = await writeBriefingProse(client, "daily", FACTS);
    expect(out.paragraphs).toEqual(["Idling was 412.3 h, with $8,211 avoidable.", "20 follow-ups are open."]);
    expect(out.source).toMatchObject({ source: "model", promptVersion: BRIEFING_PROMPT_VERSION, model: AI_MODELS.assistant, requestId: "req_1", inputTokens: 300, outputTokens: 80, fallbackReason: null });
    expect(out.source.inputHash).toMatch(/^[0-9a-f]{64}$/);
    // The model is given the facts and nothing else.
    const req = (client.messages.create as unknown as { mock: { calls: [{ messages: { content: unknown }[] }][] } }).mock.calls[0]![0];
    expect(JSON.stringify(req.messages)).toContain("412.3 h idle");
  });

  it("sends the plain text when the model works out a number of its own", async () => {
    const out = await writeBriefingProse(answering(tool({ paragraphs: ["Idling was about 29% avoidable."] })), "daily", FACTS);
    expect(out.paragraphs).toEqual([FACTS.join(" ")]);
    expect(out.source).toMatchObject({ source: "template", fallbackReason: "quoted_a_number_not_in_the_facts", requestId: "req_1" });
  });

  it("sends the plain text when the answer is off-schema, refused or missing", async () => {
    expect((await writeBriefingProse(answering(tool({ paragraphs: [] })), "daily", FACTS)).source.fallbackReason).toBe("off_schema");
    expect((await writeBriefingProse(answering([], "refusal"), "daily", FACTS)).source.fallbackReason).toBe("refused");
    expect((await writeBriefingProse(answering([{ type: "text", text: "Sure!" }], "end_turn"), "daily", FACTS)).source.fallbackReason).toBe("no_tool_use");
  });

  it("sends the plain text when there is no model on this server (D-AIN11) or the call throws", async () => {
    expect(await writeBriefingProse(null, "weekly", FACTS)).toMatchObject({ paragraphs: [FACTS.join(" ")], source: { source: "template", fallbackReason: "no_key" } });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const throwing: MessagesClient = { messages: { create: vi.fn(async () => { throw new Error("ECONNRESET"); }) as never } };
    expect((await writeBriefingProse(throwing, "daily", FACTS)).source.fallbackReason).toBe("error");
  });
});
