import { describe, expect, it } from "vitest";
import {
  CASE_COLOUR_LABELS,
  CASE_COLOUR_REASON_LABELS,
  CASE_COLOUR_REASONS,
  CASE_COLOURS,
  caseColour,
  type CaseColourCase,
  type CaseColourRun,
  type CaseColourVerdict,
} from "./followUpCaseColour.js";

/** OPERATIONS-ORCHESTRATOR-PLAN D-ORC9: one table per colour, every reason reached at least once. */
const NOW = Date.parse("2026-12-02T18:00:00Z");
const PAST = "2026-12-02T17:00:00Z";
const LATER = "2026-12-02T19:00:00Z";

const open = (o: Partial<CaseColourCase> = {}): CaseColourCase => ({
  status: "new", outcome: null, severity: "normal", dueAt: null, escalationLevel: 0, snoozed: false, ...o,
});
const closed = (outcome: "fixed" | "not_a_problem", o: Partial<CaseColourCase> = {}): CaseColourCase =>
  open({ status: "closed", outcome, ...o });
const run = (o: Partial<CaseColourRun> = {}): CaseColourRun => ({
  state: "waiting", outcome: null, recheckDueAt: null, stillPresent: null, ...o,
});

type Row = [name: string, c: CaseColourCase, r: CaseColourRun | null, expected: CaseColourVerdict];
const check = (rows: Row[]) =>
  it.each(rows)("%s", (_name, c, r, expected) => expect(caseColour(c, r, NOW)).toEqual(expected));

describe("caseColour — GREEN, resolved", () => {
  check([
    ["closed as fixed by a person", closed("fixed"), null, { colour: "green", reason: "closed_fixed" }],
    ["closed as fixed, even if it had been escalated and critical", closed("fixed", { escalationLevel: 2, severity: "urgent" }), null, { colour: "green", reason: "closed_fixed" }],
    ["open, but the playbook's recheck proved it fixed", open({ status: "called" }), run({ state: "resolved", outcome: "fixed" }), { colour: "green", reason: "recheck_fixed" }],
  ]);
});

describe("caseColour — YELLOW, waiting", () => {
  check([
    ["new, nothing due yet", open(), null, { colour: "yellow", reason: "waiting" }],
    ["driver called", open({ status: "called" }), null, { colour: "yellow", reason: "waiting" }],
    ["sent to the shop", open({ status: "sent_to_shop" }), null, { colour: "yellow", reason: "waiting" }],
    ["call back not yet due", open({ dueAt: LATER }), null, { colour: "yellow", reason: "waiting" }],
    ["message sent, recheck pending", open(), run({ recheckDueAt: LATER }), { colour: "yellow", reason: "waiting" }],
    ["recheck time passed but the recheck has not run yet", open(), run({ recheckDueAt: PAST, stillPresent: null }), { colour: "yellow", reason: "waiting" }],
    ["recheck passed and the problem is gone, run not settled yet", open(), run({ recheckDueAt: PAST, stillPresent: false }), { colour: "yellow", reason: "waiting" }],
    ["set aside — outranks past due", open({ snoozed: true, dueAt: PAST }), null, { colour: "yellow", reason: "snoozed" }],
    ["set aside — outranks the ladder (a person's decision)", open({ snoozed: true, escalationLevel: 1 }), null, { colour: "yellow", reason: "snoozed" }],
    ["awaiting a person's confirm on the desk", open(), run({ state: "awaiting_confirm" }), { colour: "yellow", reason: "waiting" }],
  ]);
});

describe("caseColour — RED, confirmed and unresolved", () => {
  check([
    ["escalated", open({ escalationLevel: 1 }), null, { colour: "red", reason: "escalated" }],
    ["critical (D-ORC12: stored as urgent) opens red at once", open({ severity: "urgent" }), null, { colour: "red", reason: "critical" }],
    ["past its due_at", open({ dueAt: PAST }), null, { colour: "red", reason: "past_due" }],
    ["due exactly now counts as past", open({ dueAt: new Date(NOW).toISOString() }), null, { colour: "red", reason: "past_due" }],
    ["past the recheck with the problem still there", open(), run({ recheckDueAt: PAST, stillPresent: true }), { colour: "red", reason: "recheck_failed" }],
    ["escalated names the ladder before the deadline", open({ escalationLevel: 2, dueAt: PAST }), null, { colour: "red", reason: "escalated" }],
  ]);
});

describe("caseColour — GRAY, false or not enough data", () => {
  check([
    ["closed as not a problem", closed("not_a_problem"), null, { colour: "gray", reason: "closed_not_a_problem" }],
    ["the run ended held on a stale fact", open(), run({ state: "held", reason: "stale_fact: position" }), { colour: "gray", reason: "held_on_data" }],
    ["the run ended held on a missing fact", open(), run({ state: "held", reason: "missing_fact: hos" }), { colour: "gray", reason: "held_on_data" }],
    ["held on the data is not confirmed, so not red even when urgent and past due", open({ severity: "urgent", dueAt: PAST }), run({ state: "held", reason: "stale_fact" }), { colour: "gray", reason: "held_on_data" }],
    ["held on the data outranks a person's snooze: there is nothing confirmed to wait on", open({ snoozed: true }), run({ state: "held", reason: "missing_fact: position" }), { colour: "gray", reason: "held_on_data" }],
    ["the playbook resolved it as not a problem", open(), run({ state: "resolved", outcome: "not_a_problem" }), { colour: "gray", reason: "run_not_a_problem" }],
  ]);
});

describe("caseColour — a held run, by its reason (ORC-C3; GRAY only on the data, D-ORC9)", () => {
  check([
    ["attempts exhausted: the playbook did all it may and the problem is still there", open(), run({ state: "held", reason: "attempts_exhausted" }), { colour: "red", reason: "attempts_exhausted" }],
    ["an AI worker handed it to a person: red, under its own reason (ORC-C5)", open(), run({ state: "held", reason: "worker_escalated" }), { colour: "red", reason: "worker_escalated" }],
    ["attempts exhausted names itself even after the rung it triggered", open({ escalationLevel: 1 }), run({ state: "held", reason: "attempts_exhausted" }), { colour: "red", reason: "attempts_exhausted" }],
    ["the driver's daily limit stopped it acting", open(), run({ state: "held", reason: "driver_limit" }), { colour: "red", reason: "limit_reached" }],
    ["the org's daily limit stopped it acting", open(), run({ state: "held", reason: "org_limit" }), { colour: "red", reason: "limit_reached" }],
    ["no executor: the system is waiting on itself", open(), run({ state: "held", reason: "no_executor" }), { colour: "yellow", reason: "no_executor" }],
    ["a person's snooze outranks an exhausted run, as it outranks the ladder", open({ snoozed: true }), run({ state: "held", reason: "attempts_exhausted" }), { colour: "yellow", reason: "snoozed" }],
    ["a playbook's own final hold says nothing about the data: the case decides (waiting)", open(), run({ state: "held", reason: "stopped" }), { colour: "yellow", reason: "waiting" }],
    ["a playbook's own final hold on an urgent case: the case decides (critical)", open({ severity: "urgent" }), run({ state: "held", reason: "stopped" }), { colour: "red", reason: "critical" }],
    ["a held run with no reason recorded: the case decides", open({ dueAt: PAST }), run({ state: "held" }), { colour: "red", reason: "past_due" }],
  ]);
});

describe("caseColour — the words", () => {
  it("names every colour and every reason", () => {
    expect(Object.keys(CASE_COLOUR_LABELS).sort()).toEqual([...CASE_COLOURS].sort());
    expect(Object.keys(CASE_COLOUR_REASON_LABELS).sort()).toEqual([...CASE_COLOUR_REASONS].sort());
  });
});
