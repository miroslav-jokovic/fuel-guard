import type Anthropic from "@anthropic-ai/sdk";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AssistantToolName } from "@silvicom/shared";
import { z } from "zod";

/**
 * One read the assistant may call, declared by the module that owns it (AIN-1,
 * `docs/plans/architecture/AI-NATIVE-PLATFORM-PLAN.md` D-AIN3; F21's D-AI2, finally built).
 *
 * ── WHAT THIS REPLACES ────────────────────────────────────────────────────────────────────────────
 * Until AIN-1 every assistant tool was a hand-written JSON schema in `insights/askTools.ts` and an
 * `if (name === …)` in `askData.ts`, both far from the read they described — and `lib/anthropic.ts`
 * already says a tool's schema is derived from its Zod schema, "never written beside it", because the
 * hand copy it replaced had drifted (F-DR7). Now a module declares the name, the words the model is
 * shown, the Zod input and the read, in ONE place beside the read; the wire schema is derived from the
 * Zod, and the model's arguments are parsed with the same Zod before the read runs.
 *
 * What stays in `packages/shared` is what the BROWSER needs too: who may call it
 * (`ASSISTANT_TOOL_ACCESS`) and which page its figure is (`ASSISTANT_TOOL_PAGE`). A capability names
 * itself by `AssistantToolName`, so a capability with no access rule does not compile.
 *
 * ── WHY `io: "input"` AND THE INTEGER BOUNDS ARE DROPPED ────────────────────────────────────────────
 * AIN-1 moves where the schema is written, not what the model sees: the derived schema must equal the
 * one it replaces (pinned by "derives exactly the wire schema the hand-written definition sent"), so
 * no eval re-run is owed for it. Zod's input-side JSON schema has no `additionalProperties: false` (the
 * hand schemas had none), and Zod writes every `.int()` with the ±2^53 safe-integer bounds, which are
 * an artefact of JavaScript numbers rather than a rule of any tool. Both differences are removed here
 * and nowhere else — `toolInputSchema` (forced tools) is left exactly as it was, because its callers
 * hash what they send. Turning on strict tool use is a later, measured step (plan §4).
 */
export interface AssistantCapability<S extends z.ZodObject = z.ZodObject> {
  name: AssistantToolName;
  /** What the model is shown: when to use it, what it returns, what it must always say. */
  description: string;
  input: S;
  run(admin: SupabaseClient, orgId: string, input: z.output<S>): Promise<unknown>;
}

/** Declares a capability, typed so `run` receives exactly what `input` parses to. */
export function assistantCapability<S extends z.ZodObject>(c: AssistantCapability<S>): AssistantCapability<S> {
  return c;
}

const SAFE = Number.MAX_SAFE_INTEGER;

/** Removes Zod's ±2^53 integer bounds (and only those) at every depth. */
function dropSafeIntegerBounds(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(dropSafeIntegerBounds);
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if ((k === "minimum" && v === -SAFE) || (k === "maximum" && v === SAFE)) continue;
    out[k] = dropSafeIntegerBounds(v);
  }
  return out;
}

/** The definition the model is shown, derived from the capability's Zod input. */
export function capabilityTool(c: AssistantCapability): Anthropic.Tool {
  const { $schema: _draft, ...schema } = z.toJSONSchema(c.input, { io: "input" }) as Record<string, unknown>;
  return { name: c.name, description: c.description, input_schema: { ...(dropSafeIntegerBounds(schema) as object), type: "object" } as Anthropic.Tool.InputSchema };
}

/**
 * Runs a capability on the model's arguments, parsed with the capability's own Zod first. A refusal is
 * thrown as a sentence naming each wrong argument, so the loop returns it to the model as an error
 * result (`is_error`) and the model can correct its call — the read never sees an argument its schema
 * does not allow.
 */
export async function runCapability(c: AssistantCapability, admin: SupabaseClient, orgId: string, raw: unknown): Promise<unknown> {
  const parsed = c.input.safeParse(raw ?? {});
  if (!parsed.success) {
    const what = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
    throw new Error(`Invalid arguments for ${c.name}: ${what}`);
  }
  return c.run(admin, orgId, parsed.data);
}
