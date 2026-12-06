import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY } from "./capabilities/index.js";
import { communicationStatus, type CommunicationEventKind } from "./communicationsContract.js";
import {
  answeredByKind,
  callDriverAction,
  callDynamicVariables,
  callOutcome,
  callPreDial,
  callStatusKind,
  spokenOptOut,
  spokenTranscript,
  VOICE_SHADOW_TO,
  type CallPreDialFacts,
} from "./driverCallContract.js";

const ok: CallPreDialFacts = {
  switchedOff: false, callsGranted: true, optedOut: false, duty: "not_driving", speedMph: 0, inHours: true,
  alreadyCalled: false, messagedWithoutReply: true,
};

describe("ORC-V1 call contract", () => {
  it("V1 dials only the office test phone, and the call action is in the registry with approval none", () => {
    expect(VOICE_SHADOW_TO).toBe("+18728008639");
    expect(ACTION_REGISTRY["messaging.call_driver"]).toBe(callDriverAction);
    expect(callDriverAction.approval).toBe("none");
  });

  it("D-ORC119: a worker's call names its run; the desk case is optional", () => {
    const base = { driverId: "22222222-2222-4222-8222-222222222222", callId: "44444444-4444-4444-8444-444444444444", templateKey: "idling.call",
      facts: { driverFirstName: "Sam", truck: "4411", place: "Joliet IL", idleMinutes: 40 } };
    const run = "88888888-8888-4888-8888-888888888888";
    expect(callDriverAction.input.safeParse(base).success).toBe(false);
    expect(callDriverAction.input.parse({ ...base, runId: run })).toMatchObject({ runId: run, caseId: null });
  });

  it("checklist A: every gate must pass, and each failure names its reason", () => {
    expect(callPreDial(ok)).toEqual({ dial: true });
    const cases: Array<[Partial<CallPreDialFacts>, unknown]> = [
      [{ switchedOff: true }, { dial: false, outcome: "refused", reason: "switched_off" }],
      [{ optedOut: true }, { dial: false, outcome: "opted_out" }],
      [{ callsGranted: false }, { dial: false, outcome: "refused", reason: "no_calls_consent" }],
      [{ alreadyCalled: true }, { dial: false, outcome: "refused", reason: "already_called" }],
      [{ messagedWithoutReply: false }, { dial: false, outcome: "refused", reason: "not_rung_three" }],
      [{ duty: "driving" }, { dial: false, outcome: "held", reason: "driving" }],
      [{ duty: "unknown" }, { dial: false, outcome: "held", reason: "duty_unknown" }],
      [{ speedMph: null }, { dial: false, outcome: "held", reason: "speed_unknown" }],
      [{ speedMph: 3 }, { dial: false, outcome: "held", reason: "moving" }],
      [{ inHours: false }, { dial: false, outcome: "held", reason: "quiet_hours" }],
    ];
    for (const [change, want] of cases) expect(callPreDial({ ...ok, ...change })).toEqual(want);
  });

  it("the facts travel as strings, with our name spelled as it is said and the call's ref for the opt-out tool", () => {
    expect(callDynamicVariables({ driverFirstName: "Sam", truck: "4411", place: "Silvicom yard", idleMinutes: 40 }, "ref-1")).toEqual({
      driver_first_name: "Sam", truck: "4411", place: "Silvi-com yard", idle_minutes: "40", call_ref: "ref-1",
    });
  });

  it("maps Telnyx's statuses and AMD verdicts onto 0721's kinds; canceled and failed are both failed", () => {
    expect(["initiated", "ringing", "analyzed"].map(callStatusKind)).toEqual([null, null, null]);
    expect(["in-progress", "completed", "no-answer", "busy", "canceled", "failed"].map(callStatusKind)).toEqual(["answered", "completed", "no_answer", "busy", "failed", "failed"]);
    expect(["human", "human_residence", "not_sure", "machine_start", "machine_end_beep", "fax_detected", "silence"].map(answeredByKind))
      .toEqual(["answered", "answered", "answered", "voicemail", "voicemail", "voicemail", null]);
  });

  it("a call's status reads its outcome: voicemail beats answered, completed is last", () => {
    const st = (...k: CommunicationEventKind[]) => communicationStatus(k.map((kind) => ({ kind })));
    expect(st("queued", "sent", "answered", "voicemail", "completed")).toBe("voicemail");
    expect(st("queued", "sent", "answered", "completed")).toBe("answered");
    expect(st("queued", "sent", "no_answer")).toBe("no_answer");
    expect(st("queued", "sent", "answered", "opted_out")).toBe("opted_out");
    expect(st("queued", "failed")).toBe("failed");
    expect(callOutcome(["queued", "sent", "busy", "completed"])).toBe("busy");
    expect(callOutcome(["queued"])).toBe("unknown");
  });

  it("checklist C14: tags and reasoning are stripped and counted; system and tool turns are not speech", () => {
    const t = spokenTranscript([
      { role: "system", content: "You are…" },
      { role: "assistant", content: "<thinking>The driver said \"No\" - meaning</thinking>Okay, thanks. <emotion value=\"grateful\"/>Drive safe." },
      { role: "user", content: "No." },
      { role: "tool", content: "{\"result\":\"ok\"}" },
      { role: "assistant", content: "<thinking>unterminated reasoning" },
    ]);
    expect(t.lines).toEqual([{ who: "assistant", text: "Okay, thanks. Drive safe." }, { who: "driver", text: "No." }]);
    expect(t.stripped).toBe(3);
  });

  it("the opt-out scan hears a stop in other words, only from the driver, and not in ordinary answers", () => {
    const d = (text: string) => [{ who: "driver" as const, text }];
    for (const s of ["Stop calling me.", "please don't call me again", "Take me off your list", "no more calls", "remove my number", "Do not call", "leave me alone"]) {
      expect(spokenOptOut(d(s))).toBe(s);
    }
    for (const s of ["No.", "I'll stop the engine", "it's cold, I need heat", "call the office"]) expect(spokenOptOut(d(s))).toBeNull();
    expect(spokenOptOut([{ who: "assistant", text: "You can say stop calling at any time." }])).toBeNull();
  });
});
