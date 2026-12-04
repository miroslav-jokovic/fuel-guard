// The idling worker as the engine runs it (ORC-I1 on W1's `OpsWorkerRuntime`): the card, the prompt, the opening
// line, the read tools over the run's facts, the one action tool, and the per-turn facts. Not handed to the runner
// yet — `runtime.ts` adds `worker:` in the PR that brings the recordings the fixture gate then requires.
//
// ── ONE MESSAGE, KEYED BY THE KIND THE RULE SAYS IS DUE ─────────────────────────────────────────────────────────
// A turn wakes only when the gate says a message of some kind is due (D-ORC68), and the model's message stands in
// for THAT one. So it is recorded as `w_notify_driver_<kind>` (`IDLING_WORKER_STEP_PREFIX`): the playbook's own
// record counts it like the rule's `first` (spacing, the driver's day), and it carries the rule's message id for the
// same kind — a fallback after a crash mid-turn finds the message already there and sends nothing twice.
import { idleMessageTemplateKey, idlingDecision, IDLING_WORKER_READ_TOOLS, idlingWorkerCard, notifyDriverAction, type IdlingFacts, type IdlingWorkerFacts, type OpsReadToolDef } from "@silvicom/shared";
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

export function idlingWorker(gather: GatherIdlingWorkerFacts): OpsWorkerRuntime<IdlingFacts> {
  return {
    card: idlingWorkerCard,
    system: idlingSystemPrompt,
    opening: (f) =>
      f.gate
        ? `Truck ${f.unitNumber} has been idling for ${Math.round(f.idleMinutes)} minutes, and the fixed rule would message its driver now. Read what you need, then act or decide.`
        : `Truck ${f.unitNumber}'s stop has ended.`,
    readTools: IDLING_WORKER_READ_TOOLS.map((t) => ({ def: t.def as unknown as OpsReadToolDef<Record<string, unknown>>, read: t.read })),
    actionTools: [idlingNotifyTool],
    async prepare(f, run, now) {
      if (!f.gate || !run.vehicle_id) return f;
      const e = f.gate.episode;
      return { ...f, worker: await gather(run.org_id, { vehicleId: run.vehicle_id, driverId: f.driverId, idleSince: e.idleSince, at: { lat: e.latest.lat, lng: e.latest.lng } }, now) };
    },
  };
}
