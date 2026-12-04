import { z } from "zod";
import { notifyDriverAction } from "../../driverMessagingContract.js";
import { definePlaybook } from "../playbookContract.js";
import { OPS_DEFAULT_MAX_TOOL_CALLS, type OpsFact, type OpsReadToolDef, type OpsReadToolResult, type OpsWorkerCard } from "../worker.js";
import { idlingPlaybook, type IdlingFacts, type IdlingHold } from "./idling.js";
import { IDLING_LEGIT_REASONS, IDLING_READ_TOOLS, idlingPolicy } from "./idlingTools.js";

/**
 * The idling worker's card (OPERATIONS-ORCHESTRATOR-PLAN v2 §5, D-ORC48; ORC-I1), on W1's contract (`worker.ts`).
 *
 * It is the P1 playbook (`idlingPlaybook`) with what the worker adds; the gate stays `idleTextDecision`, which is
 * also the fallback rule (D-ORC54), so the code rule and the worker read one policy. Version 2, because the action
 * changes: the worker reaches a driver by `messaging.notify_driver` (app + SMS together, D-ORC55/D-ORC65), never
 * by P1's `message_driver`. Version 1 keeps running in Watch until the engine's turn hook selects this card.
 *
 * ── WHAT IS DERIVED, AND FROM WHERE ─────────────────────────────────────────────────────────────────────────
 * - `legitReasons`: the gate's own excusing holds + "stated mechanical reason" (`IDLING_LEGIT_REASONS`, D-ORC69).
 * - the read tools: `IDLING_READ_TOOLS` (`idlingTools.ts`), each fact cited by id in `decide` (D-ORC69).
 * - the escalation: NONE YET, blocked on Q-ORC48 (below the card). Who it goes to is built and tested
 *   (`idling/escalation.ts`: the truck's own dispatcher when McLeod names one with a 360 login, Q-ORC32).
 * - `caseCategory: "idling"`, which D-IT12 has since added: P1's labelled `maintenance` workaround ends here.
 */

/** The `{place}`, `{truck}` and `{minutes}` slots (D-ORC70): the harness fills each from a `vehicle_now` fact. */
const SLOTS = [
  { name: "truck", fromFact: "vehicle_now.unit" },
  { name: "minutes", fromFact: "vehicle_now.idle_minutes" },
  { name: "place", fromFact: "vehicle_now.place" },
] as const;

export const IDLING_WORKER_PROMPT = { file: "prompt.v1.md", version: 1 } as const;

// ─── The read tools in the contract's shape (D-ORC49) ────────────────────────────────────────────────────────

const DESCRIPTIONS: Record<(typeof IDLING_READ_TOOLS)[number]["name"], string> = {
  vehicle_now: "The truck right now: engine state, speed, minutes idling, how far it drifted since it stopped, the place, and how fresh the sample is. Use it first, and again before deciding resolved. It does not say why the truck stopped.",
  driver_on_truck: "The driver logged into the truck: HOS duty status and its age (older than 10 minutes counts as unknown), whether a team is logged in, whether there is a phone, the texts consent, and messages already sent today. It does not show the driver's replies.",
  weather_at_truck: "The outside air temperature at the truck and whether it is outside the ruled comfort band or below the sleeper-cold mark. Unknown temperature means no weather reason holds.",
  stop_context: "Whether the truck is inside one of our yards, and each stop of its own load with its distance and appointment window. It does not know about places that are not on the truck's load.",
  equipment: "Whether the truck has an APU and whether its PTO is engaged. A truck with an APU has no weather reason to idle the main engine.",
  rule_answer: "What the fixed idle-text rule answers for the same facts: message (and which), or hold (and why). It is the fallback when you cannot decide; it does not bind you.",
};

/** One fact per field of a tool's answer: id `<tool>.<field>`, the value, and when its source observed it. */
function toFacts(tool: string, answer: Record<string, unknown>, observedAt: string): OpsFact[] {
  return Object.entries(answer).map(([field, value]) => {
    const scalar = value === null || ["string", "number", "boolean"].includes(typeof value);
    return {
      id: `${tool}.${field}`,
      text: `${field.replace(/_/g, " ")}: ${scalar ? String(value) : JSON.stringify(value)}`,
      observedAt,
      source: tool,
      value: scalar ? (value as string | number | boolean | null) : JSON.stringify(value),
    };
  });
}

/** When each tool's source saw what it reports: the sample, the HOS read, else the gather instant. */
function observedAtFor(tool: string, f: IdlingFacts): string {
  const g = f.gate!;
  const gathered = new Date(g.now).toISOString();
  if (tool === "vehicle_now") return g.episode.latest.sampledAt;
  if (tool === "driver_on_truck") return g.hos?.fetchedAt ?? gathered;
  return gathered;
}

/** The worker's read tools: definitions for the model, and each one's answer as facts (W1's registry calls `read`). */
export const IDLING_WORKER_READ_TOOLS: ReadonlyArray<{ def: OpsReadToolDef<Record<string, never>>; read: (f: IdlingFacts) => OpsReadToolResult }> = [
  ...IDLING_READ_TOOLS.map((t) => ({
    // Subject-scoped by the harness (D-ORC49): the model names nothing, so the input is empty.
    def: { key: t.name, description: DESCRIPTIONS[t.name], input: z.object({}).strict() as z.ZodType<Record<string, never>> },
    read: (f: IdlingFacts): OpsReadToolResult => {
      const answer = (t.read as (x: IdlingFacts) => Record<string, unknown>)(f);
      const withPlace = t.name === "vehicle_now" ? { ...answer, place: f.place ?? null } : answer;
      return { facts: toFacts(t.name, withPlace, observedAtFor(t.name, f)) };
    },
  })),
  {
    def: { key: "idling_policy", description: "The ruled idling policy: when a message is due, the escalation mark, the comfort band, the sleeper-cold mark, and the only reasons a stop may be closed as legitimate. Read it once per turn before deciding legit.", input: z.object({}).strict() as z.ZodType<Record<string, never>> },
    read: (f) => ({ facts: toFacts("idling_policy", idlingPolicy(), new Date(f.gate!.now).toISOString()) }),
  },
];

export const idlingWorkerCard: OpsWorkerCard<IdlingFacts, IdlingHold> = {
  ...definePlaybook<IdlingFacts, IdlingHold>({
    ...idlingPlaybook,
    version: 2,
    actions: [notifyDriverAction.key],
    caseCategory: "idling",
    // BLOCKED, not chosen (Q-ORC48): Q-ORC32 sends the idling escalation to dispatch, but D-ORC41 lists idling
    // cases on the MAINTENANCE desk, which a dispatcher cannot open — and the reachability check (Q-ORC19,
    // `followUpDesks.test.ts`) rightly refuses a rung that reaches nobody. A `fleet_manager` rung would pass it
    // and contradict Q-ORC32, so the card keeps P1's empty ladder until the owner rules which side moves. The
    // rung, once ruled, is `{ afterMin: IDLE_CALL_AFTER_TEXT_MIN, toRole: <ruled role> }` (D-IT12's 30 minutes).
    escalation: [],
  }),
  goal: "The truck stops idling when the engine is not needed, and is left alone when the ruled policy says it is.",
  prompt: IDLING_WORKER_PROMPT,
  tools: { read: IDLING_WORKER_READ_TOOLS.map((t) => t.def.key), action: [notifyDriverAction.key] },
  effort: "medium",
  maxToolCalls: OPS_DEFAULT_MAX_TOOL_CALLS,
  // §5: "Recheck in 15 minutes (card bounds 10–30)".
  recheckMin: { min: 10, max: 30 },
  legitReasons: IDLING_LEGIT_REASONS.map((r) => r.key),
  slots: SLOTS,
  // D-ORC55: app + SMS together; the call (lane V) joins when V1 is on.
  channels: ["app", "sms"],
};
