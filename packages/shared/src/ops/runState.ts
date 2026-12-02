/**
 * One run's life — one playbook working one subject once — as a pure reducer (D-ORC4, ORC-K1).
 *
 * ── Why a reducer and not status strings set wherever ────────────────────────────────────────────
 * `ops_playbook_runs.state` is written by the runner (ORC-K3), by a person confirming on the desk (lane C),
 * and by the kill switch. Three writers setting a column by hand is how a run ends up `waiting` after it was
 * cancelled. Every writer asks THIS function first, and the claim/settle RPCs of ORC-K2 refuse the same
 * transitions in SQL, so the two agree by test (the K2 matrix walks this table).
 *
 *   scheduled ──claim──► running ──wait──────────► waiting ──claim──► running …
 *       ▲                  │ └─request_confirm─► awaiting_confirm ──confirmed──► scheduled
 *       └──lease_expired───┤                          └──rejected──► cancelled
 *                          ├─resolve─► resolved   (GREEN, or GRAY when the outcome is not_a_problem)
 *                          ├─hold────► held       (GRAY: stale or missing facts, D-ORC6/D-ORC9)
 *                          └─fail────► failed
 *   any non-terminal ──cancel──► cancelled  (kill switch, mode `off`, or a person closed the case)
 *
 * `escalate` is NOT a state: escalation is a step a waiting run takes (D-ORC22), recorded on the case. A run
 * that escalated is still waiting for its recheck.
 */

export const OPS_RUN_STATES = ["scheduled", "running", "waiting", "awaiting_confirm", "resolved", "held", "failed", "cancelled"] as const;
export type OpsRunState = (typeof OPS_RUN_STATES)[number];

export const OPS_RUN_TERMINAL_STATES: readonly OpsRunState[] = ["resolved", "held", "failed", "cancelled"];
export const isTerminalRunState = (s: OpsRunState) => OPS_RUN_TERMINAL_STATES.includes(s);

/** How a run resolved. `fixed` → GREEN, `not_a_problem` → GRAY (D-ORC9). */
export const OPS_RUN_OUTCOMES = ["fixed", "not_a_problem"] as const;
export type OpsRunOutcome = (typeof OPS_RUN_OUTCOMES)[number];

export type OpsRunEvent =
  | { type: "claim" }
  | { type: "lease_expired" }
  | { type: "wait"; dueAt: string }
  | { type: "request_confirm" }
  | { type: "confirmed" }
  | { type: "rejected" }
  | { type: "resolve"; outcome: OpsRunOutcome }
  | { type: "hold"; reason: string }
  | { type: "fail"; error: string }
  | { type: "cancel"; reason: string };

export type OpsRunEventType = OpsRunEvent["type"];
export const OPS_RUN_EVENT_TYPES: readonly OpsRunEventType[] = [
  "claim", "lease_expired", "wait", "request_confirm", "confirmed", "rejected", "resolve", "hold", "fail", "cancel",
];

/**
 * The legal moves, as data. Every pair not listed is refused — the test walks all 8 × 10 pairs against
 * this table, so a new state or event cannot be added without deciding each of its pairs.
 */
export const OPS_RUN_TRANSITIONS: Readonly<Record<OpsRunState, Partial<Record<OpsRunEventType, OpsRunState>>>> = {
  scheduled: { claim: "running", cancel: "cancelled" },
  waiting: { claim: "running", cancel: "cancelled" },
  running: {
    wait: "waiting",
    request_confirm: "awaiting_confirm",
    resolve: "resolved",
    hold: "held",
    fail: "failed",
    lease_expired: "scheduled",
    cancel: "cancelled",
  },
  awaiting_confirm: { confirmed: "scheduled", rejected: "cancelled", cancel: "cancelled" },
  resolved: {},
  held: {},
  failed: {},
  cancelled: {},
};

export type OpsRunTransition = { ok: true; state: OpsRunState } | { ok: false; reason: string };

export function transitionRun(state: OpsRunState, event: OpsRunEvent): OpsRunTransition {
  const next = OPS_RUN_TRANSITIONS[state][event.type];
  if (!next) {
    return {
      ok: false,
      reason: isTerminalRunState(state) ? `run is ${state}; it never moves again` : `cannot ${event.type} a ${state} run`,
    };
  }
  // Payload checks: an event that is legal in shape but empty in content is refused too, because the row
  // it produces would be unexplainable ("held" with no reason is exactly a GRAY nobody can read).
  if (event.type === "wait" && !Number.isFinite(Date.parse(event.dueAt))) return { ok: false, reason: "wait needs a valid dueAt" };
  if ((event.type === "hold" || event.type === "cancel") && !event.reason.trim()) return { ok: false, reason: `${event.type} needs a reason` };
  if (event.type === "fail" && !event.error.trim()) return { ok: false, reason: "fail needs an error" };
  return { ok: true, state: next };
}
