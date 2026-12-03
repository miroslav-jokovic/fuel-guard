import { describe, expect, it } from "vitest";
import {
  OPS_ACTION_EVENT_TYPES,
  OPS_ACTION_STATUSES,
  OPS_ACTION_TRANSITIONS,
  opsIdempotencyKey,
  parseOpsIdempotencyKey,
  transitionAction,
  type OpsActionEventType,
  type OpsActionStatus,
} from "./actionState.js";
import {
  OPS_RUN_EVENT_TYPES,
  OPS_RUN_STATES,
  OPS_RUN_TERMINAL_STATES,
  transitionRun,
  type OpsRunEvent,
  type OpsRunEventType,
  type OpsRunState,
} from "./runState.js";

/** A well-formed event of each type, so a refusal is about the PAIR and never the payload. */
const sample: Record<OpsRunEventType, OpsRunEvent> = {
  claim: { type: "claim" },
  lease_expired: { type: "lease_expired" },
  wait: { type: "wait", dueAt: "2026-12-02T15:00:00Z" },
  request_confirm: { type: "request_confirm" },
  confirmed: { type: "confirmed" },
  rejected: { type: "rejected" },
  resolve: { type: "resolve", outcome: "fixed" },
  hold: { type: "hold", reason: "at_stop" },
  fail: { type: "fail", error: "samsara 500" },
  cancel: { type: "cancel", reason: "mode off" },
};

/** The whole legal set, written out independently of OPS_RUN_TRANSITIONS so the test is not the table. */
const LEGAL_RUN: Record<string, OpsRunState> = {
  "scheduled:claim": "running",
  "scheduled:cancel": "cancelled",
  "waiting:claim": "running",
  "waiting:cancel": "cancelled",
  "running:wait": "waiting",
  "running:request_confirm": "awaiting_confirm",
  "running:resolve": "resolved",
  "running:hold": "held",
  "running:fail": "failed",
  "running:lease_expired": "scheduled",
  "running:cancel": "cancelled",
  "awaiting_confirm:confirmed": "scheduled",
  "awaiting_confirm:rejected": "cancelled",
  "awaiting_confirm:cancel": "cancelled",
};

describe("run state machine (D-ORC4)", () => {
  const pairs = OPS_RUN_STATES.flatMap((s) => OPS_RUN_EVENT_TYPES.map((e) => [s, e] as const));

  it("covers every state × event pair (8 × 10)", () => {
    expect(pairs).toHaveLength(80);
  });

  describe.each(pairs.filter(([s, e]) => !LEGAL_RUN[`${s}:${e}`]))("refuses %s → %s", (state, event) => {
    it("is refused", () => {
      const r = transitionRun(state, sample[event]);
      expect(r.ok).toBe(false);
    });
  });

  it.each(Object.entries(LEGAL_RUN))("allows %s → %s", (pair, to) => {
    const [state, event] = pair.split(":") as [OpsRunState, OpsRunEventType];
    expect(transitionRun(state, sample[event])).toEqual({ ok: true, state: to });
  });

  it.each(OPS_RUN_TERMINAL_STATES)("a %s run never moves again, not even to cancelled", (state) => {
    for (const e of OPS_RUN_EVENT_TYPES) {
      const r = transitionRun(state, sample[e]);
      expect(r).toEqual({ ok: false, reason: `run is ${state}; it never moves again` });
    }
  });

  it("refuses a hold or cancel with no reason, a fail with no error, a wait with no valid time", () => {
    expect(transitionRun("running", { type: "hold", reason: " " }).ok).toBe(false);
    expect(transitionRun("running", { type: "cancel", reason: "" }).ok).toBe(false);
    expect(transitionRun("running", { type: "fail", error: "" }).ok).toBe(false);
    expect(transitionRun("running", { type: "wait", dueAt: "soon" }).ok).toBe(false);
  });
});

const LEGAL_ACTION: Record<string, OpsActionStatus> = {
  "pending:mark_sent": "sent",
  "pending:fail": "failed",
  "sent:succeed": "succeeded",
  "sent:fail": "failed",
  "sent:mark_unverified": "unverified",
  "unverified:reconciled": "succeeded",
  "unverified:fail": "failed",
  // ORC-K6 (D-ORC38): the executor sent nothing — not now (defer), never (cancel), or too late (expire).
  "pending:defer": "pending",
  "pending:cancel": "cancelled",
  "pending:expire": "expired",
  "sent:defer": "pending",
  "sent:cancel": "cancelled",
  "sent:expire": "expired",
};

describe("action lifecycle (D-ORC14, D-ORC15)", () => {
  const pairs = OPS_ACTION_STATUSES.flatMap((s) => OPS_ACTION_EVENT_TYPES.map((e) => [s, e] as const));

  it("the table and the independent list agree", () => {
    const fromTable = Object.entries(OPS_ACTION_TRANSITIONS).flatMap(([s, m]) => Object.entries(m).map(([e, to]) => [`${s}:${e}`, to]));
    expect(Object.fromEntries(fromTable)).toEqual(LEGAL_ACTION);
  });

  describe.each(pairs.filter(([s, e]) => !LEGAL_ACTION[`${s}:${e}`]))("refuses %s → %s", (status, event) => {
    it("is refused", () => {
      expect(transitionAction(status, event as OpsActionEventType).ok).toBe(false);
    });
  });

  it("an unverified send is never moved back to sent, so it can never be re-sent automatically", () => {
    expect(transitionAction("unverified", "mark_sent").ok).toBe(false);
  });

  it("an unverified send is never deferred, cancelled or expired: only the executor's own answer says nothing went out", () => {
    for (const e of ["defer", "cancel", "expire"] as const) expect(transitionAction("unverified", e).ok).toBe(false);
  });
});

describe("idempotency key (D-ORC14)", () => {
  const run = "6f1c2b9e-0d3a-4c55-9a77-2e1f0b8c4d21";

  it("is deterministic and round-trips", () => {
    const k = opsIdempotencyKey(run, "notify", 1);
    expect(k).toBe(`run:${run}:notify:1`);
    expect(opsIdempotencyKey(run, "notify", 1)).toBe(k);
    expect(parseOpsIdempotencyKey(k)).toEqual({ runId: run, stepKey: "notify", attempt: 1 });
  });

  it("refuses a non-uuid run, a bad step key, or an attempt below 1", () => {
    expect(() => opsIdempotencyKey("run-1", "notify", 1)).toThrow();
    expect(() => opsIdempotencyKey(run, "Notify Driver", 1)).toThrow();
    expect(() => opsIdempotencyKey(run, "notify", 0)).toThrow();
    expect(() => opsIdempotencyKey(run, "notify", 1.5)).toThrow();
    expect(parseOpsIdempotencyKey(`run:${run}:notify:0`)).toBeNull();
    expect(parseOpsIdempotencyKey("efs:abc")).toBeNull();
  });
});
