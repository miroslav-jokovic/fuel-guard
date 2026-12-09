// The idling playbook's runtime (OPERATIONS-ORCHESTRATOR-PLAN ORC-P1, D-ORC21.1): what only the API can do around
// the pure declaration in packages/shared (`idlingPlaybook`) — read the facts for one run's stop, say whether the
// stop is over, and name the message the gate's "act" means. In P1 the runner records that message as `would_act`
// and sends nothing (Watch, D-ORC11).
import { idleMessageTemplateKey, idleTextMessage, idlingDecision, idlingWorkerCard, notifyDriverAction, type IdleTextKind, type IdlingFacts, type IdlingHold } from "@silvicom/shared";
import type { OpsPlannedAction, OpsRunRow, OpsWorkerRuntime, PlaybookRuntime } from "../../../modules/ops/index.js";
import type { ReadIdlingWorld } from "./world.js";
import { playbookMessageId } from "../messageId.js";

/** The signal a run is started from: one IDLE-TEXTS episode (`idle_episodes.id`). */
export const IDLING_SOURCE_KIND = "idle_episode";

/**
 * The message's id, chosen before the call (D-ORC14) and the same on every replay: a stop gets each kind of text
 * at most once (`dueText` gives each kind once per stop), so run + kind names one message. Formatted as an RFC
 * 9562 version-5-shaped uuid so the driver thread can store it as `messages.id` (`messaging.notify_driver`'s app message,
 * M2), and the same id keys its text.
 */
/** `kind` is a text's kind, or `"call"` for the run's one call (ORC-V1 rung 3, D-ORC119: one call per run). */
export function idlingMessageId(runId: string, kind: IdleTextKind | "call"): string {
  return playbookMessageId(`idling:${runId}:${kind}`);
}

/**
 * ORC-I1: the declaration is the worker's card (version 2: one action, `messaging.notify_driver`, app + SMS together),
 * with or without the worker. Without it, the code rule below decides alone; with it, the worker takes the turn the
 * rails leave open and the code rule is its fallback (D-ORC54). Either way a message goes by `notify_driver`, which is
 * what the card declares — the harness refuses an action the declaration does not list.
 */
export function idlingRuntime(readWorld: ReadIdlingWorld, worker?: OpsWorkerRuntime<IdlingFacts>): PlaybookRuntime<IdlingFacts, IdlingHold> {
  return {
    contract: idlingWorkerCard,
    worker,

    async gather(orgId: string, run: OpsRunRow, now: Date) {
      const world = await readWorld(orgId, now);
      const ep = run.source_id ? world.episodes.get(run.source_id) : undefined;
      if (!ep) {
        // The stop is closed (or its truck has no position). Its truck's newest sample says whether we still
        // hear from it: fresh → the idling ended (`resolved`); silent → the engine holds on the data (GRAY).
        const sampledAt = run.vehicle_id ? (world.sampledAt.get(run.vehicle_id) ?? null) : null;
        return {
          facts: { open: false, position: sampledAt ? { sampledAt } : null, gate: null, driverId: null, carrier: world.carrier, unitNumber: "", idleMinutes: 0 },
          observedAt: { position: sampledAt },
        };
      }
      const sampledAt = ep.gate.episode.latest.sampledAt;
      return {
        facts: { open: true, position: { sampledAt }, gate: ep.gate, driverId: ep.driverId, carrier: world.carrier, unitNumber: ep.unitNumber, idleMinutes: ep.idleMinutes, place: ep.place },
        observedAt: { position: sampledAt },
      };
    },

    // D-ORC118: the sample the gate judged — the runner reads the truck's live-map row again right before acting
    // and holds unless it is fresh and within SAME_PLACE_METERS of this one.
    usedPosition: (f) => (f.gate ? { lat: f.gate.episode.latest.lat, lng: f.gate.episode.latest.lng, sampledAt: f.gate.episode.latest.sampledAt } : null),
    // D-ORC118 (2026-12-09): the duty status the message names. On 12-08 a would-be text said "in the sleeper" from a
    // clock read four minutes before the act, while the clock and the log both said off duty by then.
    usedDutyStatus: (f) => f.gate?.hos?.dutyStatus ?? null,

    // A stop that ended while the truck still reports ended because the engine went off or the truck drove on:
    // the idling is over (GREEN). Ended on a data gap, the position is stale and the engine holds first.
    resolved: (f) => (f.open ? null : "fixed"),

    plan(f: IdlingFacts, run: OpsRunRow): readonly OpsPlannedAction[] {
      const d = idlingDecision(f);
      if (!("send" in d) || !f.driverId) return [];
      return [
        {
          // The kind is the step key: a stop's first, second and evening texts are three different decisions.
          stepKey: d.send,
          capability: notifyDriverAction.key,
          request: {
            driverId: f.driverId,
            text: idleTextMessage(f.carrier, f.unitNumber, f.idleMinutes, d.send),
            messageId: idlingMessageId(run.id, d.send),
            runId: run.id,
            // Categorised (`idling.text.<kind>`, D-ORC37): the opt-out check before the send, and the STOP that
            // records one, read the category from this key.
            templateKey: idleMessageTemplateKey(d.send),
          },
          driverId: f.driverId,
        },
      ];
    },
  };
}
