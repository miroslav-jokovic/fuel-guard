import { z } from "zod";
import { defineAction, type ActionContract } from "./capabilities/action.js";
import { driverMessageCategory } from "./driverMessagingContract.js";
import { recordId } from "./recordId.js";

/**
 * The automated driver call (OPERATIONS-ORCHESTRATOR-PLAN §7.1, D-ORC75; ORC-V1, lane V). Everything that DECIDES
 * about a call is here and pure, so the dialer, its tests and the daily numbers read one rule; the Telnyx client,
 * the ledger writes and the webhooks are `apps/api/src/modules/messaging/voice/`.
 *
 * Rulings this file carries (orchestrator-log 2026-12-04-ORC-V1-*.md):
 *   · D-ORC98 — the problem's facts travel IN the dial request (`AIAssistantDynamicVariables`). Only that problem's
 *     facts, never the driver's record; there is no facts webhook.
 *   · Checklist A — consent, hours, "not driving", one call per problem, rung 3 and the kill switch are decided in
 *     code before dialling, never by the assistant (`callPreDial`).
 *   · Checklist C — the transcript is stripped of tags and reasoning, and scanned for opt-out words after every call:
 *     the assistant's `record_opt_out` tool is the fast path, the scan is the guarantee (`spokenTranscript`,
 *     `spokenOptOut`).
 *   · The coordinator's V1 rule: **Shadow only, and Shadow dials the office test phone, never a driver.**
 */

/**
 * The ONE number V1 may dial (coordinator, 2026-12-04: "SHADOW CALLS TO 8728008639 ONLY"). A constant, not a
 * setting, ON PURPOSE: no environment variable, row or request can point a V1 call at a driver. Dialling drivers is
 * V2's, and V2 changes this file — a reviewed code change, not a configuration one.
 */
export const VOICE_SHADOW_TO = "+18728008639";

/** The company's call-back number, spoken in the opening and the voicemail (47 CFR 64.1200(b); research rule 2). */
export const VOICE_CALL_BACK_NUMBER = "+18775030525";

/** Checklist B10: a driver call is short. Telnyx's default is four hours. */
export const VOICE_CALL_TIME_LIMIT_SECONDS = 120;
/** How long it rings before Telnyx gives up (`Timeout`); the test calls rang 21 s into voicemail. */
export const VOICE_CALL_RING_SECONDS = 30;

/**
 * Checklist A2: the truck counts as stopped only at or below this speed. 49 CFR 392.82 forbids allowing hand-held
 * phone use while driving, "including when stopped in traffic", so a crawling truck is a moving one.
 */
export const VOICE_CALL_MAX_SPEED_MPH = 0;

/**
 * The facts a call carries (D-ORC98): the problem's, as the assistant's `{{…}}` variables. Every value a string,
 * as Telnyx's `AIAssistantDynamicVariables` requires; `call_ref` is our ledger id, which the assistant puts on its
 * `record_opt_out` tool URL so the opt-out names the call it was said on.
 */
export const callFactsSchema = z.object({
  driverFirstName: z.string().trim().min(1).max(60),
  truck: z.string().trim().min(1).max(40),
  place: z.string().trim().min(1).max(160),
  idleMinutes: z.number().int().min(1).max(24 * 60),
});
export type CallFacts = z.infer<typeof callFactsSchema>;

/** Telnyx spells our name as it is said (test log 2026-12-04: "Silvicom" was said three ways). */
export function spokenName(text: string): string {
  return text.replace(/silvicom/gi, "Silvi-com");
}

export function callDynamicVariables(facts: CallFacts, callRef: string): Record<string, string> {
  return {
    driver_first_name: spokenName(facts.driverFirstName),
    truck: spokenName(facts.truck),
    place: spokenName(facts.place),
    idle_minutes: String(facts.idleMinutes),
    call_ref: callRef,
  };
}

/**
 * `messaging.call_driver`: one AI call about one problem. Approval `none` like `notify_driver` (D-ORC65): what bounds
 * it is `callPreDial`, in code. Risk `reversible` for notify_driver's reason — a call cannot be unmade, but a wrong
 * one is answered the way the office answers one today. `callId` is the idempotency key, chosen before the dial
 * (D-ORC14): the ledger row `driver_call:<callId>` is written and claimed first, so a replay never dials twice.
 */
export const callDriverAction = defineAction({
  key: "messaging.call_driver",
  module: "messaging",
  target: "messaging.driver",
  intent: "call",
  input: z.object({
    driverId: recordId(),
    callId: recordId(),
    /**
     * The problem (D-ORC119): the worker's run that asks. One call per problem (D-ORC75) and rung 3 are both read
     * from the ledger's `communications.run_id` (0719): an idling problem has no desk case until it escalates, and its
     * messages carry `case_id = null`, so a case cannot be the key.
     */
    runId: recordId(),
    /** The desk case, when the call is made inside one: a second key for both checks, and written on the call's row. */
    caseId: recordId().nullable().default(null),
    actionId: recordId().nullable().default(null),
    vehicleId: recordId().nullable().default(null),
    templateKey: z.string().trim().min(1).max(120).refine((k) => driverMessageCategory(k) !== null, {
      message: "templateKey must be <category>.<template>, with a case category (idling.call)",
    }),
    facts: callFactsSchema,
  }),
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 30_000,
  auditAction: "messaging.driver_called",
  sectionRequired: "dispatch",
});
export type CallDriverInput = z.input<typeof callDriverAction.input>;

export function driverCallActions(): ActionContract[] {
  return [callDriverAction];
}

// ─── Checklist A: before dialling, decided in code ───────────────────────────────────────────────

/** What the dialer read, each from its owner (consent, opt-outs, ELD, position, zones, the ledger, the switch). */
export interface CallPreDialFacts {
  /** The kill switch: the global `ops.disabled` or the carrier's cap at `off` (D-ORC50, O1's drill). */
  switchedOff: boolean;
  /** A1: the newest `calls` fact grants calls AT the driver's current number (`contactAllowed`). */
  callsGranted: boolean;
  /** A1: an opt-out of this category's calls, or of everything (`optedOutCategories(…, "call")`). */
  optedOut: boolean;
  /** A2: the driver's newest ELD duty status, fresh within HOS_FRESH_MS; `unknown` holds (D-ORC71). */
  duty: "driving" | "not_driving" | "unknown";
  /** A2: the truck's newest speed, null when unknown (unknown holds). */
  speedMph: number | null;
  /** A2: 09:00–20:00 at the truck (D-ORC74, `canSendSmsInZones`). */
  inHours: boolean;
  /** A2: a call was already placed for this problem — its run, or its case when it has one (D-ORC75, D-ORC119). */
  alreadyCalled: boolean;
  /** A3: rung 3 — a message (app or text) from this problem's run (or case) went out, and no reply came back after it. */
  messagedWithoutReply: boolean;
}

export type CallHoldReason = "quiet_hours" | "driving" | "duty_unknown" | "moving" | "speed_unknown";
export type CallRefusal = "switched_off" | "no_calls_consent" | "already_called" | "not_rung_three" | "no_phone" | "unknown_driver" | "not_configured" | "provider_refused";

export type CallPreDial =
  | { dial: true }
  | { dial: false; outcome: "held"; reason: CallHoldReason }
  | { dial: false; outcome: "refused"; reason: CallRefusal }
  | { dial: false; outcome: "opted_out" };

/**
 * Checklist A as one decision. The order matters only for which reason is reported; every check must pass.
 * `held` = not now, the runner may try at its next wake (hours, driving); `refused` = not this call, and waiting
 * will not change it. Nothing here is the assistant's to decide.
 */
export function callPreDial(f: CallPreDialFacts): CallPreDial {
  if (f.switchedOff) return { dial: false, outcome: "refused", reason: "switched_off" };
  if (f.optedOut) return { dial: false, outcome: "opted_out" };
  if (!f.callsGranted) return { dial: false, outcome: "refused", reason: "no_calls_consent" };
  if (f.alreadyCalled) return { dial: false, outcome: "refused", reason: "already_called" };
  if (!f.messagedWithoutReply) return { dial: false, outcome: "refused", reason: "not_rung_three" };
  if (f.duty === "driving") return { dial: false, outcome: "held", reason: "driving" };
  if (f.duty === "unknown") return { dial: false, outcome: "held", reason: "duty_unknown" };
  if (f.speedMph === null) return { dial: false, outcome: "held", reason: "speed_unknown" };
  if (f.speedMph > VOICE_CALL_MAX_SPEED_MPH) return { dial: false, outcome: "held", reason: "moving" };
  if (!f.inHours) return { dial: false, outcome: "held", reason: "quiet_hours" };
  return { dial: true };
}

/** What one `call_driver` came to, in the runner's driver-send vocabulary plus the call's own reasons. */
export type CallDriverOutcome =
  | { outcome: "dialled"; communicationId: string; callSid: string }
  | { outcome: "replayed"; communicationId: string }
  | { outcome: "held"; reason: CallHoldReason | "error_before_send"; communicationId: null }
  | { outcome: "opted_out"; communicationId: null }
  | { outcome: "refused"; reason: CallRefusal; communicationId: string | null }
  | { outcome: "uncertain"; communicationId: string };

// ─── Outcomes: Telnyx's words → the ledger's ─────────────────────────────────────────────────────

/** 0721: the call's own event kinds, beside a message's. */
export const CALL_EVENT_KINDS = ["answered", "voicemail", "no_answer", "busy", "completed"] as const;
export type CallEventKind = (typeof CALL_EVENT_KINDS)[number];

/**
 * A TeXML status callback's `CallStatus` as a ledger kind, or null for a step that is not a fact worth a row
 * (`initiated`, `ringing`, and `analyzed`, which carries the cost and is recorded by its own key). `canceled` and
 * `failed` are both `failed` (0721's header): nobody was reached, nothing more will come.
 */
export function callStatusKind(callStatus: string | null | undefined): "answered" | "no_answer" | "busy" | "completed" | "failed" | null {
  switch ((callStatus ?? "").toLowerCase()) {
    case "answered":
    case "in-progress":
      return "answered";
    case "completed":
      return "completed";
    case "no-answer":
      return "no_answer";
    case "busy":
      return "busy";
    case "canceled":
    case "failed":
      return "failed";
    default:
      return null;
  }
}

/** Answering-machine detection's verdict (`AnsweredBy`). Telnyx: treat `not_sure` as a person. */
export function answeredByKind(answeredBy: string | null | undefined): "answered" | "voicemail" | null {
  const a = (answeredBy ?? "").toLowerCase();
  if (!a) return null;
  if (a.startsWith("machine") || a === "fax_detected" || a === "fax") return "voicemail";
  if (a.startsWith("human") || a === "not_sure" || a === "unknown") return "answered";
  return null; // `silence` and anything new: no verdict, the status callbacks still say how it ended
}

/** How a call ended, from its events, for the summary and the Calls tab (D-ORC99): answered · voicemail · no answer · busy. */
export type CallOutcome = "answered" | "voicemail" | "no_answer" | "busy" | "failed" | "unknown";

export function callOutcome(kinds: Iterable<string>): CallOutcome {
  const k = new Set(kinds);
  if (k.has("voicemail")) return "voicemail";
  if (k.has("answered")) return "answered";
  if (k.has("no_answer")) return "no_answer";
  if (k.has("busy")) return "busy";
  if (k.has("failed")) return "failed";
  return "unknown";
}

// ─── Checklist C14: the transcript we keep, and the opt-out scan ─────────────────────────────────

export interface SpokenLine {
  who: "assistant" | "driver";
  text: string;
}

/**
 * The spoken words only. Removes `<thinking>…</thinking>`-style blocks whole, then any remaining `<…>` tag, and
 * counts each removal (a defect signal — the assistant was told never to write one). Lines left empty are dropped;
 * roles other than the assistant and the person called (system, tool) are not speech and are dropped.
 */
export function spokenTranscript(messages: ReadonlyArray<{ role?: string; content?: unknown; text?: unknown }>): { lines: SpokenLine[]; stripped: number } {
  let stripped = 0;
  const lines: SpokenLine[] = [];
  for (const m of messages) {
    const role = String(m.role ?? "").toLowerCase();
    const who = role === "assistant" ? "assistant" : role === "user" ? "driver" : null;
    if (!who) continue;
    const raw = typeof m.content === "string" ? m.content : typeof m.text === "string" ? m.text : "";
    let text = raw.replace(/<(thinking|reasoning|scratchpad|thought)[^>]*>[\s\S]*?(<\/\1>|$)/gi, () => {
      stripped += 1;
      return " ";
    });
    text = text.replace(/<[^>]{1,200}>/g, () => {
      stripped += 1;
      return " ";
    });
    text = text.replace(/\s+/g, " ").trim();
    if (text) lines.push({ who, text: text.slice(0, 2000) });
  }
  return { lines, stripped };
}

/**
 * D-ORC73 "unclear = stop", as a word scan over what the DRIVER said. Wide on purpose: a false stop costs one
 * category's calls, a missed one costs a call the driver refused (and up to $1,500 under the TCPA).
 */
const OPT_OUT_PATTERNS: readonly RegExp[] = [
  /\bstop\s+(calling|call(ing)?\s+me|these\s+calls|the\s+calls)\b/i,
  /\b(don'?t|do\s+not|never)\s+call\b/i,
  /\b(no|quit)\s+(more\s+)?call(s|ing)\b/i,
  /\btake\s+me\s+off\b/i,
  /\bremove\s+(me|my\s+number)\b/i,
  /\b(unsubscribe|opt\s*out)\b/i,
  /\bleave\s+me\s+alone\b/i,
];

export function spokenOptOut(lines: readonly SpokenLine[]): string | null {
  for (const l of lines) {
    if (l.who !== "driver") continue;
    if (OPT_OUT_PATTERNS.some((p) => p.test(l.text))) return l.text;
  }
  return null;
}
