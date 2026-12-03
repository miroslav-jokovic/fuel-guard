// The idling playbook's runtime (OPERATIONS-ORCHESTRATOR-PLAN ORC-P1, D-ORC21.1): what only the API can do around
// the pure declaration in packages/shared (`idlingPlaybook`) — read the facts for one run's stop, say whether the
// stop is over, and name the message the gate's "act" means. In Watch the runner records that message as
// `would_act` and sends nothing (D-ORC11).
//
// ORC-P2: the message goes by the channel `idlingChannel` names (our driver app first, then SMS, D-ORC18), so the
// capability planned — and recorded on a Watch step — is `messaging.message_driver` or `messaging.text_driver`.
//
// ORC-P2b (version 3): `idlingDue` names up to two acts a cycle — the call line (`followups.open_case`, D-IT12,
// D-ORC40: step `call`, once a stop) and the message, or else the SMS fallback for an app message left unread
// (step `<kind>_sms`, D-ORC18). The call line goes first: it is the office's, it reaches no driver, and a send held
// by the window or the driver's day must not hold it back. The rails get the cycle's facts as read
// (`idlingHarmFacts`, D-ORC33) and the decision's facts without the clock (`idlingDecisionFacts`, D-ORC43). In
// Watch every one of them is a `would_act` step and nothing is called or sent (idlingComplete.test.ts, each "inert
// in Watch" test).
import { createHash } from "node:crypto";
import { IDLING_CALL_STEP, idleMessageTemplateKey, idleTextMessage, idlingDecisionFacts, idlingDue, idlingFallbackStep, idlingHarmFacts, idlingPlaybook, type IdleTextKind, type IdlingFacts, type IdlingHold, type OpenCaseInput } from "@silvicom/shared";
import type { OpsPlannedAction, OpsRunRow, PlaybookRuntime } from "../../../modules/ops/index.js";
import type { ReadIdlingWorld } from "./world.js";

/** The signal a run is started from: one IDLE-TEXTS episode (`idle_episodes.id`). */
export const IDLING_SOURCE_KIND = "idle_episode";

/**
 * The message's id, chosen before the call (D-ORC14) and the same on every replay: a stop gets each kind of text
 * at most once (`dueText` gives each kind once per stop), and each kind's SMS fallback at most once, so run + step
 * key (`first`, `first_sms`…) names one message. Formatted as an RFC
 * 9562 version-5-shaped uuid so the driver thread can store it as `messages.id` (`messaging.message_driver`, M2).
 */
export function idlingMessageId(runId: string, stepKey: string): string {
  const h = createHash("sha256").update(`idling:${runId}:${stepKey}`).digest("hex");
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
          facts: { open: false, position: sampledAt ? { sampledAt } : null, gate: null, driverId: null, hasLiveApp: false, carrier: world.carrier, unitNumber: "", idleMinutes: 0, samsaraVehicleId: null, optedOut: null, inShop: null, appMessage: null, called: false },
          observedAt: { position: sampledAt },
        };
      }
      const sampledAt = ep.gate.episode.latest.sampledAt;
      return {
        facts: {
          open: true,
          position: { sampledAt },
          gate: ep.gate,
          driverId: ep.driverId,
          hasLiveApp: ep.hasLiveApp,
          carrier: world.carrier,
          unitNumber: ep.unitNumber,
          idleMinutes: ep.idleMinutes,
          samsaraVehicleId: ep.samsaraVehicleId,
          optedOut: ep.optedOut,
          inShop: ep.inShop,
          appMessage: ep.appMessage,
          called: ep.called,
        },
        observedAt: { position: sampledAt },
      };
    },

    // A stop that ended while the truck still reports ended because the engine went off or the truck drove on:
    // the idling is over (GREEN). Ended on a data gap, the position is stale and the engine holds first.
    resolved: (f) => (f.open ? null : "fixed"),

    plan(f: IdlingFacts, run: OpsRunRow): readonly OpsPlannedAction[] {
      const due = idlingDue(f);
      // The gate passed, so something is due; a driverless stop is never due (`idlingDue`), and planning nothing
      // is the safe answer to a gate/plan disagreement (the run waits and asks again).
      if (!f.driverId || !f.gate) return [];
      const out: OpsPlannedAction[] = [];
      if (due.call && f.samsaraVehicleId && run.source_id) out.push({ stepKey: IDLING_CALL_STEP, capability: "followups.open_case", request: callLine(f, run), driverId: null });
      if (due.message) out.push(message(f, run, due.message.kind, due.message.kind, due.message.capability, due.message.channel));
      else if (due.fallback) out.push(message(f, run, due.fallback, idlingFallbackStep(due.fallback), "messaging.text_driver", "text"));
      return out;
    },

    // D-ORC33 (ORC-K5): the five facts this cycle read; a fact it did not read stays unchecked (idlingRails.ts).
    harmFacts: (f) => idlingHarmFacts(f),
    // D-ORC43 (ORC-K6b): the decision's facts without the clock, so a dock's unchanged hold is not rewritten.
    decisionFacts: idlingDecisionFacts,
  };
}

/**
 * The message the cycle owes: its step key is the decision (`first`, or `first_sms` for the fallback of an unread
 * `first`), whatever channel carries it. Categorised (`idling.<channel>.<kind>`, D-ORC37): the opt-out check
 * before the send, and the STOP that records one, read the category from this key.
 */
function message(f: IdlingFacts, run: OpsRunRow, kind: IdleTextKind, stepKey: string, capability: string, channel: "app" | "text"): OpsPlannedAction {
  const driverId = f.driverId!;
  return {
    stepKey,
    capability,
    request: {
      driverId,
      text: idleTextMessage(f.carrier, f.unitNumber, f.idleMinutes, kind, channel === "app" ? "app" : "sms"),
      messageId: idlingMessageId(run.id, stepKey),
      runId: run.id,
      templateKey: idleMessageTemplateKey(kind, channel),
    },
    driverId,
  };
}

/**
 * D-IT12's call line, as a case on the follow-ups desk (D-ORC40) through lane C's capability — never a direct
 * `openOrAttachCase`: the outbox keys it, Watch records it, and the desk owns the case. The case names the truck
 * (Samsara's id, as `follow_ups` does) and points at the stop (`idle_episode`), with the run that opened it.
 * `windowDays: 1`: a stop that idles again the next day is a new call, not the old case re-opened (D-ORC8).
 */
function callLine(f: IdlingFacts, run: OpsRunRow): Record<string, unknown> {
  const input: OpenCaseInput = {
    playbookKey: idlingPlaybook.key,
    engineCase: null,
    category: "idling",
    severity: "normal",
    subjectKind: "truck",
    subjectKey: f.samsaraVehicleId!,
    subjectName: f.unitNumber || null,
    source: { kind: "idle_episode", id: run.source_id! },
    runId: run.id,
    at: new Date(Date.parse(f.gate!.episode.idleSince)).toISOString(),
    windowDays: 1,
  };
  return { ...input };
}
