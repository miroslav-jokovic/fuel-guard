import { createHash } from "node:crypto";
import {
  AI_MODELS,
  briefingFallbackProse,
  briefingProseSchema,
  proseQuotesOnlyFacts,
  type BriefingKind,
  type BriefingProseSource,
} from "@silvicom/shared";
import { callForcedTool, type ForcedTool, type MessagesClient } from "../../../lib/anthropic.js";

/**
 * The briefing's prose (OPERATIONS-ORCHESTRATOR-PLAN D-ORC23, D-ORC25): a model writes up to three short
 * paragraphs AROUND the computed fact lines, and decides nothing.
 *
 * ── BOUNDED, AND ALWAYS ANSWERED ──────────────────────────────────────────────────────────────────────
 * The model sees the fact lines and nothing else — no tool to read with, no table, no other carrier — and
 * must answer through one tool whose schema is `briefingProseSchema` (`callForcedTool` validates it). Then
 * one more check the schema cannot make: every number in its paragraphs must be a number in the facts
 * (`proseQuotesOnlyFacts`). A total it added up or a percentage it worked out is a figure no page shows.
 *
 * Any other outcome — no key on this server (D-AIN11: unsetting `ANTHROPIC_API_KEY` is the platform's AI
 * kill switch), a refusal, an off-schema answer, a network error — sends the plain text: the facts as one
 * paragraph. A briefing is never held for its prose; only its FIGURES can stop it (figures.ts).
 *
 * The model is Ask 360's (`AI_MODELS.assistant`, Haiku 5.5, F21 Q-AI1): the same short-summary-over-given-
 * facts work, already measured and in `AI_MODEL_PROFILES`. What was asked and how it went is recorded in
 * the briefing itself (`BriefingProseSource`) — no `ai_runs` table (D-AIN10).
 */

/** Bump when the instructions below change: it is recorded on every briefing, so a change is traceable. */
export const BRIEFING_PROMPT_VERSION = "briefing-prose-v1";

const SYSTEM = [
  "You write the short summary at the top of a trucking company's operations briefing email.",
  "You are given fact lines that were computed from the company's own pages. Write one to three short paragraphs for a busy fleet manager.",
  "Rules:",
  "- Use only the facts given. Never add, total, subtract, average, round or convert a number; copy any number exactly as it is written in a fact.",
  "- Do not mention anything the facts do not state. If a fact says there is no data, say so plainly.",
  "- Lead with what changed or what needs attention; say when something is steady.",
  "- Plain business English for a reader whose first language may not be English: short sentences, no idioms, no exclamation marks, no headings, no bullet points.",
].join("\n");

const PROSE_TOOL: ForcedTool<{ paragraphs: string[] }> = {
  name: "write_briefing_summary",
  description: "Return the briefing's summary as one to three short paragraphs.",
  schema: briefingProseSchema,
};

export interface BriefingProseResult {
  paragraphs: string[];
  source: BriefingProseSource;
}

const template = (facts: readonly string[], inputHash: string | null, fallbackReason: string | null, model: string | null = null): BriefingProseResult => ({
  paragraphs: briefingFallbackProse(facts),
  source: { source: "template", promptVersion: BRIEFING_PROMPT_VERSION, model, inputHash, requestId: null, inputTokens: null, outputTokens: null, fallbackReason },
});

/**
 * `client` is null when this server has no model (no key). Never throws: the worst answer is the plain
 * text, with the reason recorded.
 */
export async function writeBriefingProse(
  client: MessagesClient | null,
  kind: BriefingKind,
  facts: readonly string[],
  model: string = AI_MODELS.assistant,
): Promise<BriefingProseResult> {
  const user = [`This is the ${kind} briefing. The facts:`, ...facts.map((f) => `- ${f}`)].join("\n");
  const inputHash = createHash("sha256").update(`${BRIEFING_PROMPT_VERSION}\n${model}\n${user}`).digest("hex");
  if (!client) return template(facts, inputHash, "no_key");
  try {
    const out = await callForcedTool(client, { model, system: SYSTEM, user, tool: PROSE_TOOL, maxTokens: 700 });
    const usage = { requestId: out.requestId, inputTokens: out.usage.input, outputTokens: out.usage.output };
    const fallback = (reason: string): BriefingProseResult => {
      const t = template(facts, inputHash, reason, model);
      return { ...t, source: { ...t.source, ...usage } };
    };
    if (out.kind !== "ok") return fallback(out.kind);
    const paragraphs = out.value.paragraphs.map((p) => p.trim());
    if (!proseQuotesOnlyFacts(paragraphs, facts)) return fallback("quoted_a_number_not_in_the_facts");
    return {
      paragraphs,
      source: { source: "model", promptVersion: BRIEFING_PROMPT_VERSION, model, inputHash, ...usage, fallbackReason: null },
    };
  } catch (e) {
    console.error(`[briefings] prose failed, sending the plain text: ${e instanceof Error ? e.message : String(e)}`);
    return template(facts, inputHash, "error", model);
  }
}
