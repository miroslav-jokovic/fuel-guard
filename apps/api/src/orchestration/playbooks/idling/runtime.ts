// The idling playbook's runtime (OPERATIONS-ORCHESTRATOR-PLAN ORC-P1, D-ORC21.1): what only the API can do around
// the pure declaration in packages/shared (`idlingPlaybook`) — read the facts for one run's stop, say whether the
// stop is over, and name the message the gate's "act" means. In Watch the runner records that message as
// `would_act` and sends nothing (D-ORC11).
//
// ORC-P2: the message goes by the channel `idlingChannel` names (our driver app first, then SMS, D-ORC18), so the
// capability planned — and recorded on a Watch step — is `messaging.message_driver` or `messaging.text_driver`.
import { createHash } from "node:crypto";
import { idleMessageTemplateKey, idleTextMessage, idlingCapability, idlingChannel, idlingDecision, idlingPlaybook, type IdleTextKind, type IdlingFacts, type IdlingHold } from "@silvicom/shared";
import type { OpsPlannedAction, OpsRunRow, PlaybookRuntime } from "../../../modules/ops/index.js";
import type { ReadIdlingWorld } from "./world.js";

/** The signal a run is started from: one IDLE-TEXTS episode (`idle_episodes.id`). */
export const IDLING_SOURCE_KIND = "idle_episode";

/**
 * The message's id, chosen before the call (D-ORC14) and the same on every replay: a stop gets each kind of text
 * at most once (`dueText` gives each kind once per stop), so run + kind names one message. Formatted as an RFC
 * 9562 version-5-shaped uuid so the driver thread can store it as `messages.id` (`messaging.message_driver`, M2).
 */
export function idlingMessageId(runId: string, kind: IdleTextKind): string {
  const h = createHash("sha256").update(`idling:${runId}:${kind}`).digest("hex");
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function idlingRuntime(readWorld: ReadIdlingWorld): PlaybookRuntime<IdlingFacts, IdlingHold> {
  return {
    contract: idlingPlaybook,

    async gather(orgId: string, run: OpsRunRow, now: Date) {
      const world = await readWorld(orgId, now);
      const ep = run.source_id ? world.episodes.get(run.source_id) : undefined;
      if (!ep) {
        // The stop is closed (or its truck has no position). Its truck's newest sample says whether we still
        // hear from it: fresh → the idling ended (`resolved`); silent → the engine holds on the data (GRAY).
        const sampledAt = run.vehicle_id ? (world.sampledAt.get(run.vehicle_id) ?? null) : null;
        return {
          facts: { open: false, position: sampledAt ? { sampledAt } : null, gate: null, driverId: null, hasLiveApp: false, carrier: world.carrier, unitNumber: "", idleMinutes: 0 },
          observedAt: { position: sampledAt },
        };
      }
      const sampledAt = ep.gate.episode.latest.sampledAt;
      return {
        facts: { open: true, position: { sampledAt }, gate: ep.gate, driverId: ep.driverId, hasLiveApp: ep.hasLiveApp, carrier: world.carrier, unitNumber: ep.unitNumber, idleMinutes: ep.idleMinutes },
        observedAt: { position: sampledAt },
      };
    },

    // A stop that ended while the truck still reports ended because the engine went off or the truck drove on:
    // the idling is over (GREEN). Ended on a data gap, the position is stale and the engine holds first.
    resolved: (f) => (f.open ? null : "fixed"),

    plan(f: IdlingFacts, run: OpsRunRow): readonly OpsPlannedAction[] {
      const d = idlingDecision(f);
      // The gate passed, so the channel is one that sends; `null` here would be a gate/channel disagreement, and
      // planning nothing is the safe answer to it (the run waits and asks again).
      const channel = idlingChannel(f);
      const capability = idlingCapability(channel);
      if (!("send" in d) || !f.driverId || !capability) return [];
      return [
        {
          // The kind is the step key: a stop's first, second and evening messages are three different decisions,
          // whatever channel each goes by.
          stepKey: d.send,
          capability,
          request: {
            driverId: f.driverId,
            text: idleTextMessage(f.carrier, f.unitNumber, f.idleMinutes, d.send, channel.step === "driver_app" ? "app" : "sms"),
            messageId: idlingMessageId(run.id, d.send),
            runId: run.id,
            // Categorised (`idling.<channel>.<kind>`, D-ORC37): the opt-out check before the send, and the STOP
            // that records one, read the category from this key, whichever channel carries it.
            templateKey: idleMessageTemplateKey(d.send, channel.step === "driver_app" ? "app" : "text"),
          },
          driverId: f.driverId,
        },
      ];
    },
  };
}
