// The idling worker as the engine runs it (ORC-I1 on W1's `OpsWorkerRuntime`): the card, the prompt, the opening
// line, the read tools over the run's facts, the two action tools (the message, then the call), and the per-turn facts. Not handed to the runner
// yet — `runtime.ts` adds `worker:` in the PR that brings the recordings the fixture gate then requires.
//
// ── ONE MESSAGE, KEYED BY THE KIND THE RULE SAYS IS DUE ─────────────────────────────────────────────────────────
// A turn wakes only when the gate says a message of some kind is due (D-ORC68), and the model's message stands in
// for THAT one. So it is recorded as `w_notify_driver_<kind>` (`IDLING_WORKER_STEP_PREFIX`): the playbook's own
// record counts it like the rule's `first` (spacing, the driver's day), and it carries the rule's message id for the
// same kind — a fallback after a crash mid-turn finds the message already there and sends nothing twice.
import { callDriverAction, IDLE_MESSAGE_CATEGORY, idleMessageTemplateKey, idlingDecision, idlingPlace, IDLING_WORKER_READ_TOOLS, idlingWorkerCard, notifyDriverAction, type IdlingFacts, type IdlingWorkerFacts, type OpsReadToolDef } from "@silvicom/shared";
import { z } from "zod";
import type { OpsRunRow, OpsWorkerActionTool, OpsWorkerRuntime } from "../../../modules/ops/index.js";
import { idlingSystemPrompt } from "./prompt.js";
import { idlingMessageId } from "./runtime.js";
import type { WorkerFactsSubject } from "./workerFacts.js";
import { IDLING_WORKER_STEP_PREFIX } from "./world.js";

export type GatherIdlingWorkerFacts = (orgId: string, s: WorkerFactsSubject, now: Date) => Promise<IdlingWorkerFacts>;

/** The kind the rule says is due now; the model's message is that one. Null when none is due (no turn then). */
function dueKind(f: IdlingFacts) {
  const d = idlingDecision(f);
  return "send" in d ? d.send : null;
}

/** What the model writes: the body only. The carrier's name and "Reply STOP to end." are added by the send path. */
const notifyFromModel = z.object({ text: z.string() }).strict() as z.ZodType<Record<string, unknown>>;

export const idlingNotifyTool: OpsWorkerActionTool<IdlingFacts> = {
  key: notifyDriverAction.key,
  description:
    "Message the truck's driver in the app and by text, together. Write the body only, in plain friendly words: the carrier's name and how to stop texts are added for you. Every number and name goes through a slot — {truck}, {minutes}, {place} — never typed. Once per turn.",
  input: notifyFromModel,
  messageField: "text",
  plan(input, f: IdlingFacts, run: OpsRunRow) {
    // The harness only plans a call after the gate said act, so a kind is due; "first" is never reached in practice
    // and keeps the key well-formed if it were.
    const kind = dueKind(f) ?? "first";
    return {
      stepKey: `${IDLING_WORKER_STEP_PREFIX}${kind}`,
      capability: notifyDriverAction.key,
      request: { driverId: f.driverId, text: String(input.text), messageId: idlingMessageId(run.id, kind), runId: run.id, templateKey: idleMessageTemplateKey(kind) },
      driverId: f.driverId,
    };
  },
};

// ── THE CALL (ORC-V1 rung 3, D-ORC75, D-ORC119) ──────────────────────────────────────────────────────────────
// The model asks for the call; it writes no words — the assistant's script is in Telnyx, and the call carries only
// this problem's facts (D-ORC98), planned here from the run's facts, never from the model's input. Whether it may go
// (an app/text about this run went out with no reply since, consent for calls, the opt-out, duty, speed, hours, one
// call per run, the switch) is the dialer's `callPreDial`; a held or refused call fails with its reason and is never
// retried, so the run's next step (the office) decides. V1 rings only the office test phone (`VOICE_SHADOW_TO`).

/** The call's `templateKey`: the idle category's, so the category opt-out of idling messages covers calls too. */
export const IDLING_CALL_TEMPLATE_KEY = `${IDLE_MESSAGE_CATEGORY}.call`;
/** `callFactsSchema` bounds: a call never says "0 minutes" or more than a day. */
const callMinutes = (m: number) => Math.min(24 * 60, Math.max(1, Math.round(m)));

export const idlingCallTool: OpsWorkerActionTool<IdlingFacts> = {
  key: callDriverAction.key,
  description:
    "Call the truck's driver: an automated voice call about this stop, the third step after the app message and the text. You write nothing; the call says the truck, the place and the minutes from the facts. Ask for it only after your message went out and the truck is still idling with no reply. The dialer decides whether it may ring now and tells you if not. Once per problem.",
  input: z.object({}).strict() as z.ZodType<Record<string, unknown>>,
  plan(_input, f: IdlingFacts, run: OpsRunRow) {
    return {
      stepKey: "call",
      capability: callDriverAction.key,
      request: {
        driverId: f.driverId,
        callId: idlingMessageId(run.id, "call"),
        runId: run.id,
        vehicleId: run.vehicle_id,
        templateKey: IDLING_CALL_TEMPLATE_KEY,
        // An unknown name or place is sent empty and the call's input refuses it: a call is never placed on a guess.
        facts: { driverFirstName: f.worker?.driverFirstName ?? "", truck: f.unitNumber, place: idlingPlace(f.place) ?? "", idleMinutes: callMinutes(f.idleMinutes) },
      },
      driverId: f.driverId,
    };
  },
};

export function idlingWorker(gather: GatherIdlingWorkerFacts): OpsWorkerRuntime<IdlingFacts> {
  return {
    card: idlingWorkerCard,
    system: idlingSystemPrompt,
    opening: (f) =>
      f.gate
        ? `Truck ${f.unitNumber} has been idling for ${Math.round(f.idleMinutes)} minutes, and the fixed rule would message its driver now. Read what you need, then act or decide.`
        : `Truck ${f.unitNumber}'s stop has ended.`,
    readTools: IDLING_WORKER_READ_TOOLS.map((t) => ({ def: t.def as unknown as OpsReadToolDef<Record<string, unknown>>, read: t.read })),
    actionTools: [idlingNotifyTool, idlingCallTool],
    async prepare(f, run, now) {
      if (!f.gate || !run.vehicle_id) return f;
      const e = f.gate.episode;
      return { ...f, worker: await gather(run.org_id, { vehicleId: run.vehicle_id, driverId: f.driverId, idleSince: e.idleSince, at: { lat: e.latest.lat, lng: e.latest.lng } }, now) };
    },
  };
}
