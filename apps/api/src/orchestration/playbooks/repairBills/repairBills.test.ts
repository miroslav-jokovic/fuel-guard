import { describe, expect, it } from "vitest";
import {
  ACTION_REGISTRY, emptyRepairBill, REPAIR_BILL_WORKER_HAND_OFF_REASONS, REPAIR_BILLS_OPEN_CASE_ACTION, repairBillsPlaybook, type RepairBill,
} from "@silvicom/shared";
import { createOpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import { opsTick, type AnyPlaybookRuntime, type OpsActionExecutor, type OpsRunnerDeps } from "../../../modules/ops/index.js";
import { BILL_HAND_OFF_REASONS, type BillMailRow, type BillMatch, type BillUnitSubject } from "../../../modules/fleetpal/index.js";
import type { ReadOfBytes } from "../../../modules/document-reading/index.js";
import { decideRepairBill } from "./decide.js";
import { REPAIR_BILLS_MAX_RUNS_PER_SOURCE, repairBillsRuntime, startRepairBillRuns, usedUpBills, type RepairBillsDeps } from "./runtime.js";

// RW-B4 (MAIN rulings D-RW49, D-RW52, D-RW53): a bill from the bills mailbox is read, checked, matched and — in this
// version, every time — handed to a person through `followups.open_case`, on the matched truck or else on the bill.
// Invented ids, shops and amounts throughout (the repository is public).

const ORG = "00000000-0000-4000-8000-0000000000a1";
const MAIL = "00000000-0000-4000-8000-0000000000c1";
const SHA = "b".repeat(64);
const T0 = new Date("2026-12-09T15:00:00Z");

const bill = (over: Partial<RepairBill> = {}): RepairBill => ({
  ...emptyRepairBill(),
  title: "INVOICE",
  vendor: { name: "Example Truck Repair", storeNumber: "12", street: null, city: null, state: null, zip: null, phone: null },
  invoiceNumber: "A-100",
  lines: [
    { kind: "labor", description: "Replace hose", partNumber: null, quantity: "1", unitPrice: "100.00", amount: "100.00" },
    { kind: "part", description: "Hose", partNumber: "H-1", quantity: "1", unitPrice: "50.00", amount: "50.00" },
  ],
  subtotal: "150.00",
  total: "150.00",
  ...over,
});

const exact: BillMatch = {
  outcome: "attach", workOrderFleetpalId: "fp-wo-1", purchaseOrderFleetpalId: "fp-po-1", storeFleetpalId: "fp-st-1", storeRung: "store_number",
  unitFleetpalId: "fp-unit-1", unitRung: "vin", billNumber: "A100", numberFrom: "invoice",
};

describe("decideRepairBill — why the bill goes to a person (RW-B4)", () => {
  it("an exact match to an office-opened FleetPal work order is handed off until lane W's draft can name it (D-RW52)", () => {
    expect(decideRepairBill(bill(), exact)).toEqual({ reason: "fleetpal_wo_without_360_order", unitFleetpalId: "fp-unit-1" });
  });

  it("an estimate or a quote is not a bill, and a credit is always a person's (Q-RW9)", () => {
    expect(decideRepairBill(bill({ title: "ESTIMATE" }), exact).reason).toBe("not_a_bill");
    expect(decideRepairBill(bill({ title: "Quote" }), exact).reason).toBe("not_a_bill");
    expect(decideRepairBill(bill({ title: "CREDIT MEMO" }), exact).reason).toBe("credit");
    expect(decideRepairBill(bill({ total: "(150.00)" }), exact).reason).toBe("credit");
  });

  it("a number already at the store, and a file already placed, are said as such", () => {
    expect(decideRepairBill(bill(), { outcome: "duplicate", why: "number_at_store" }).reason).toBe("invoice_already_in_fleetpal");
    expect(decideRepairBill(bill(), { outcome: "duplicate", why: "same_file" }).reason).toBe("file_already_settled");
  });

  it("the matcher's own hand-off reason is passed through, with the unit it did find", () => {
    expect(decideRepairBill(bill(), { outcome: "hand_off", reason: "two_open_work_orders", unitFleetpalId: "fp-unit-2" }))
      .toEqual({ reason: "two_open_work_orders", unitFleetpalId: "fp-unit-2" });
    expect(decideRepairBill(bill(), { outcome: "hand_off", reason: "no_unit" })).toEqual({ reason: "no_unit", unitFleetpalId: null });
  });

  it("a bill whose lines do not add up to its total, or cannot be told, is a person's", () => {
    expect(decideRepairBill(bill({ total: "999.00", subtotal: null }), exact).reason).toBe("does_not_add_up");
    expect(decideRepairBill(bill({ lines: [], subtotal: null }), exact).reason).toBe("cannot_tell_if_it_adds_up");
  });

  it("every reason fits the ledger's column and none is both the worker's and the matcher's", () => {
    for (const r of [...REPAIR_BILL_WORKER_HAND_OFF_REASONS, ...BILL_HAND_OFF_REASONS]) expect(r.length).toBeLessThanOrEqual(200);
    expect(REPAIR_BILL_WORKER_HAND_OFF_REASONS.filter((r) => (BILL_HAND_OFF_REASONS as readonly string[]).includes(r))).toEqual([]);
  });
});

const mailRow = (over: Partial<BillMailRow> = {}): BillMailRow => ({
  id: MAIL, state: "received", fileSha256: SHA, fileName: "bill.pdf", receivedAt: "2026-12-09T14:00:00.000Z", firstSeenAt: "2026-12-09T14:01:00.000Z",
  documentSourceId: "src-1", intakeRefusal: null, runId: null, ...over,
});
const doneRead = (b: RepairBill): ReadOfBytes => ({ status: "done", sourceId: "src-1", readId: "read-1", failureCode: null, result: b, evidence: [] });

function harness(
  mode: "watch" | "act" | "off",
  opts: { read?: ReadOfBytes; match?: BillMatch; unit?: BillUnitSubject | null; fleetpalSyncedAt?: string | null; caseResult?: Record<string, unknown> } = {},
) {
  let now = T0;
  const store = createOpsMemoryStore(() => now, ORG);
  store.switches.playbookMode = mode;
  const mails = new Map<string, BillMailRow>([[MAIL, mailRow()]]);
  const settles: Array<{ id: string; reason: string; followUpId?: string | null }> = [];
  const stamps: Array<{ id: string; runId: string }> = [];
  let read: ReadOfBytes = opts.read ?? doneRead(bill());
  const deps: RepairBillsDeps = {
    readMail: async (_org, id) => mails.get(id) ?? null,
    readBill: async () => read,
    matchBill: async () => opts.match ?? exact,
    unitSubject: async () => (opts.unit === undefined ? { kind: "truck", key: "samsara-v-1", name: "T-101" } : opts.unit),
    handOffs: async (_org, runId) =>
      store.actions
        .filter((a) => a.runId === runId && a.capability === REPAIR_BILLS_OPEN_CASE_ACTION && a.status === "succeeded")
        .map((a) => ({ stepKey: a.key.split(":")[2]!, result: a.result ?? null })),
    async settleHandedOff(_org, id, reason, followUpId) {
      settles.push(followUpId ? { id, reason, followUpId } : { id, reason });
      mails.set(id, { ...mails.get(id)!, state: "handed_off" });
    },
    // FleetPal's paperwork swept ten minutes before each look, unless a test says otherwise (B#9).
    async stampRun(_org, id, runId) {
      stamps.push({ id, runId });
      mails.set(id, { ...mails.get(id)!, runId });
    },
    fleetpalSyncedAt: async () => (opts.fleetpalSyncedAt !== undefined ? opts.fleetpalSyncedAt : new Date(now.getTime() - 10 * 60_000).toISOString()),
  };
  const calls: Array<Record<string, unknown>> = [];
  const executor: OpsActionExecutor = {
    async execute(call) {
      calls.push(call.request as Record<string, unknown>);
      return { kind: "succeeded", result: opts.caseResult ?? { caseId: "case-1", how: "opened" } };
    },
  };
  const runner: OpsRunnerDeps = {
    store,
    playbooks: new Map<string, AnyPlaybookRuntime>([["repair_bills", repairBillsRuntime(deps) as AnyPlaybookRuntime]]),
    executors: { [REPAIR_BILLS_OPEN_CASE_ACTION]: executor },
    audit: async () => true,
    dayStart: async () => "2026-12-09T06:00:00.000Z",
    worker: "runner-a",
    now: () => now,
  };
  async function tick(minutes = 1) {
    await startRepairBillRuns(store, ORG, [...mails.values()].filter((m) => m.state === "received" || m.state === "failed"));
    await opsTick(runner, false);
    now = new Date(now.getTime() + minutes * 60_000);
  }
  const acts = (outcome: string) => store.steps.filter((s) => s.kind === "act" && s.outcome === outcome);
  return { store, mails, settles, stamps, calls, tick, acts, setRead: (r: ReadOfBytes) => { read = r; } };
}

describe("repair_bills — the declaration (RW-B4)", () => {
  it("declares only the hand-off: drafting and attaching arrive with lane W's actions (D-RW52, D-RW53)", () => {
    expect(repairBillsPlaybook.actions).toEqual([REPAIR_BILLS_OPEN_CASE_ACTION]);
    expect(ACTION_REGISTRY[REPAIR_BILLS_OPEN_CASE_ACTION]).toBeDefined();
    expect(repairBillsPlaybook.vehicleSubjects).toBe(false);
  });
});

describe("repair_bills on the engine (RW-B4)", () => {
  it("Shadow records the hand-off it would make and writes nothing: no case, no settled bill, no draft", async () => {
    const h = harness("watch");
    for (let i = 0; i < 6; i++) await h.tick(5);
    expect(h.acts("would_act").length).toBeGreaterThanOrEqual(1);
    expect(h.acts("would_act").length).toBeLessThanOrEqual(repairBillsPlaybook.maxAttempts);
    expect(h.calls).toEqual([]);
    expect(h.settles).toEqual([]);
    expect(h.mails.get(MAIL)!.state).toBe("received");
    expect(h.store.actions).toEqual([]);
  });

  it("switched on, a matched bill is raised once on its truck, the ledger keeps the reason, and the run ends GREEN", async () => {
    const h = harness("act");
    for (let i = 0; i < 4; i++) await h.tick(5);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({
      playbookKey: "repair_bills", engineCase: null, category: "maintenance", subjectKind: "truck", subjectKey: "samsara-v-1",
      subjectName: "T-101", source: null, runId: h.store.runs[0]!.id, at: "2026-12-09T14:00:00.000Z",
    });
    expect(h.settles).toEqual([{ id: MAIL, reason: "fleetpal_wo_without_360_order", followUpId: "case-1" }]);
    expect(h.store.runs.map((r) => [r.state, r.subject_kind, r.subject_id])).toEqual([["resolved", "repair_bill", MAIL]]);
  });

  it("a handed-off bill names the case its hand-off went to, and still settles when the action named none (0770, B#3)", async () => {
    const h = harness("act");
    for (let i = 0; i < 4; i++) await h.tick(5);
    expect(h.settles).toEqual([{ id: MAIL, reason: "fleetpal_wo_without_360_order", followUpId: "case-1" }]);
    const none = harness("act", { caseResult: { how: "opened" } });
    for (let i = 0; i < 4; i++) await none.tick(5);
    expect(none.settles).toEqual([{ id: MAIL, reason: "fleetpal_wo_without_360_order" }]);
  });

  it("with no unit found, the case is on the bill itself, keyed by its ledger row (D-RW49)", async () => {
    const h = harness("act", { match: { outcome: "hand_off", reason: "no_unit" }, unit: null });
    for (let i = 0; i < 3; i++) await h.tick(5);
    expect(h.calls[0]).toMatchObject({ subjectKind: "repair_bill", subjectKey: MAIL, subjectName: "Example Truck Repair #A-100" });
    expect(h.settles).toEqual([{ id: MAIL, reason: "no_unit", followUpId: "case-1" }]);
  });

  it("a unit with no truck or trailer on the roster falls back to the bill", async () => {
    const h = harness("act", { unit: null });
    for (let i = 0; i < 3; i++) await h.tick(5);
    expect(h.calls[0]).toMatchObject({ subjectKind: "repair_bill", subjectKey: MAIL });
  });

  it("waits while the bill is being read, spending no attempt, then acts on the read", async () => {
    const h = harness("act", { read: { status: "no_read", sourceId: "src-1" } });
    for (let i = 0; i < 3; i++) await h.tick(10);
    expect(h.calls).toEqual([]);
    expect(h.store.steps.some((s) => s.holdReason === "bill_being_read")).toBe(true);
    h.setRead(doneRead(bill({ title: "CREDIT MEMO" })));
    for (let i = 0; i < 3; i++) await h.tick(10);
    expect(h.settles).toEqual([{ id: MAIL, reason: "credit", followUpId: "case-1" }]);
  });

  it("a read that failed, or never came within a day, goes to a person on the bill", async () => {
    const failed = harness("act", { read: { status: "failed", sourceId: "src-1", readId: "r", failureCode: "refusal", result: null, evidence: [] } });
    for (let i = 0; i < 3; i++) await failed.tick(5);
    expect(failed.settles).toEqual([{ id: MAIL, reason: "read_failed", followUpId: "case-1" }]);
    expect(failed.calls[0]).toMatchObject({ subjectKind: "repair_bill", subjectName: "bill.pdf" });

    const never = harness("act", { read: { status: "no_source" } });
    never.mails.set(MAIL, mailRow({ firstSeenAt: "2026-12-08T14:00:00.000Z" }));
    for (let i = 0; i < 3; i++) await never.tick(5);
    expect(never.settles).toEqual([{ id: MAIL, reason: "read_never_finished", followUpId: "case-1" }]);
  });

  it("a file intake refused goes to a person on the bill at once, asking the reader nothing (B#2, 0761)", async () => {
    const h = harness("act", { read: { status: "no_source" } });
    h.mails.set(MAIL, mailRow({ fileName: "logo.png", documentSourceId: null, intakeRefusal: "too_small" }));
    for (let i = 0; i < 3; i++) await h.tick(5);
    expect(h.settles).toEqual([{ id: MAIL, reason: "intake_refused", followUpId: "case-1" }]);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]).toMatchObject({ subjectKind: "repair_bill", subjectKey: MAIL, subjectName: "logo.png" });
    expect(h.store.steps.some((s) => s.holdReason === "bill_being_read")).toBe(false);
  });

  it("does not hand a bill off on a FleetPal that stopped syncing: the run holds on the stale fact and nobody is told (B#9)", async () => {
    const stale = harness("act", { fleetpalSyncedAt: new Date(T0.getTime() - 5 * 3_600_000).toISOString() });
    for (let i = 0; i < 3; i++) await stale.tick(5);
    expect(stale.calls).toEqual([]);
    expect(stale.settles).toEqual([]);
    expect(stale.store.steps.some((s) => s.holdReason === "stale_fact")).toBe(true);

    const never = harness("act", { fleetpalSyncedAt: null });
    for (let i = 0; i < 3; i++) await never.tick(5);
    expect(never.calls).toEqual([]);
    expect(never.store.steps.some((s) => s.holdReason === "missing_fact")).toBe(true);
  });

  it("a bill already settled ends its run and raises nothing; switched off, no run starts", async () => {
    const h = harness("act");
    h.mails.set(MAIL, mailRow({ state: "handed_off" }));
    await h.tick();
    expect(h.store.runs).toEqual([]); // not an open row: the detector starts nothing
    const off = harness("off");
    await off.tick();
    expect(off.store.runs).toEqual([]);
  });

  it("against the shipped ACTION_REGISTRY, Shadow records one would_act and waits for its recheck", async () => {
    const h = harness("watch");
    await h.tick();
    expect(h.store.runs.map((r) => r.state)).toEqual(["waiting"]);
    expect(h.acts("would_act")).toHaveLength(1);
  });
});

describe("the ledger names the run, and says when a bill's runs are used up (lane B audit B#6)", () => {
  it("the run stamps itself on the bill once, in every mode — bookkeeping, not an outcome", async () => {
    const h = harness("watch");
    for (let i = 0; i < 3; i++) await h.tick(5);
    expect(h.stamps).toHaveLength(1);
    expect(h.stamps[0]).toEqual({ id: MAIL, runId: h.store.runs[0]!.id });
    expect(h.mails.get(MAIL)!.state).toBe("received");
  });

  const run = (state: string, reason: string | null = null) => ({ sourceId: MAIL, state, reason }) as never;
  const used = (...runs: never[]) => usedUpBills(runs, [mailRow()]);

  it("a bill whose last run failed after the last allowed run is used up, with why", () => {
    const failed = Array.from({ length: REPAIR_BILLS_MAX_RUNS_PER_SOURCE }, () => run("failed", "repair_bill_mails: boom"));
    expect(used(...failed)).toEqual([{ id: MAIL, runs: 3, why: "3 runs ended without an outcome; the last: failed — repair_bill_mails: boom" }]);
    expect(used(run("cancelled", "kill_switch"), run("failed", "x"), run("cancelled", "kill_switch"))).toHaveLength(1);
  });

  it("is not used up while a run is open, before the last run, when resolved, or held only for being watched (D-RW62)", () => {
    expect(used(run("failed", "x"), run("failed", "x"))).toEqual([]);
    expect(used(run("failed", "x"), run("failed", "x"), run("waiting"))).toEqual([]);
    expect(used(run("failed", "x"), run("failed", "x"), run("resolved"))).toEqual([]);
    expect(used(run("failed", "x"), run("failed", "x"), run("held", "attempts_exhausted"))).toEqual([]);
    expect(usedUpBills(Array.from({ length: 3 }, () => run("failed", "x")), [mailRow({ state: "failed" })])).toEqual([]);
  });

  it("the detector marks a used-up bill failed on its own org", async () => {
    const { sweepRepairBills } = await import("./detector.js");
    const { createSupabaseRecorder, expectOrgScoped } = await import("../../../testing/supabaseRecorder.js");
    const store = createOpsMemoryStore(() => T0, ORG);
    store.switches.playbookMode = "act";
    store.runsForSources = async () => Array.from({ length: 3 }, () => run("failed", "boom"));
    const rec = createSupabaseRecorder({ tables: { repair_bill_mails: [
      { id: MAIL, state: "received", file_sha256: SHA, file_name: null, received_at: "2026-12-09T14:00:00Z", first_seen_at: "2026-12-09T14:01:00Z",
        document_source_id: "src-1", intake_refusal: null, run_id: null },
    ] } });
    expect(await sweepRepairBills(rec.client, store, [ORG], T0)).toEqual({ started: 0, failed: 1, failedOrgs: 0 });
    expect(rec.writtenRows("repair_bill_mails")).toEqual([
      { state: "failed", error: "3 runs ended without an outcome; the last: failed — boom", attempts: 3, last_tried_at: T0.toISOString() },
    ]);
    expectOrgScoped(rec, ORG);
  });
});

describe("the detector's pass (RW-B4)", () => {
  it("starts a run per open bill of each org, and one org's failure never stops the next", async () => {
    const { sweepRepairBills } = await import("./detector.js");
    const { createSupabaseRecorder } = await import("../../../testing/supabaseRecorder.js");
    const store = createOpsMemoryStore(() => T0, ORG);
    store.switches.playbookMode = "watch";
    const rec = createSupabaseRecorder({ tables: { repair_bill_mails: (q) => {
      const org = q.filters().find((f) => f.col === "org_id")?.val;
      if (org === "broken-org") return { data: null, error: { message: "boom" } };
      return [{ id: MAIL, state: "received", file_sha256: SHA, file_name: null, received_at: "2026-12-09T14:00:00Z", first_seen_at: "2026-12-09T14:01:00Z" }];
    } } });
    expect(await sweepRepairBills(rec.client, store, ["broken-org", ORG])).toEqual({ started: 1, failed: 0, failedOrgs: 1 });
    expect(store.runs.map((r) => [r.playbook_key, r.subject_kind, r.subject_id, r.source_kind])).toEqual([["repair_bills", "repair_bill", MAIL, "repair_bill_mail"]]);
  });
});
